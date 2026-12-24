use super::*;
use rustls::{crypto::ring, SignatureScheme};
use std::{env, slice};
use windows_sys::Win32::Security::Cryptography::{
    CertCreateCertificateContext, CertFreeCertificateContext, X509_ASN_ENCODING,
};

#[test]
#[ignore = "requires disposable non-exportable CurrentUser/My fixtures on Windows"]
fn windows_user_store_signs_with_the_selected_cng_keys() {
    let rsa = fixture("HAPPIER_M11_WINDOWS_RSA_REF");
    let software_rsa = fixture("HAPPIER_M11_WINDOWS_SOFTWARE_RSA_REF");
    let ecdsa = fixture("HAPPIER_M11_WINDOWS_ECDSA_REF");
    let wrong_usage =
        env::var("HAPPIER_M11_WINDOWS_SERVER_ONLY_REF").expect("server-only fixture reference");

    assert!(matches!(
        acquire(&wrong_usage),
        Err(IdentityError::Unavailable)
    ));
    assert!(matches!(
        acquire("0000000000000000000000000000000000000000"),
        Err(IdentityError::Unavailable)
    ));

    // The person's list offers each usable identity by the reference that signs with it.
    let listed = identities().unwrap_or_else(|error| panic!("could not list identities: {error}"));
    let is_listed = |reference: &str| listed.iter().any(|identity| identity.reference.eq_ignore_ascii_case(reference));
    for variable in [
        "HAPPIER_M11_WINDOWS_RSA_REF",
        "HAPPIER_M11_WINDOWS_SOFTWARE_RSA_REF",
        "HAPPIER_M11_WINDOWS_ECDSA_REF",
    ] {
        assert!(is_listed(&env::var(variable).unwrap()), "{variable} is not listed");
    }
    assert!(!is_listed(&wrong_usage));
    assert!(listed.iter().all(|identity| !identity.label.is_empty() && identity.expires_at_ms > 0));

    let message = b"Happier Windows client certificate test transcript";
    assert!(rsa
        .schemes
        .contains(&u16::from(SignatureScheme::RSA_PSS_SHA256)));
    assert!(rsa
        .schemes
        .contains(&u16::from(SignatureScheme::RSA_PKCS1_SHA256)));
    assert!(!rsa
        .schemes
        .contains(&u16::from(SignatureScheme::RSA_PSS_SHA512)));
    assert!(software_rsa
        .schemes
        .contains(&u16::from(SignatureScheme::RSA_PSS_SHA512)));
    for scheme in &rsa.schemes {
        assert_signature(&rsa, SignatureScheme::from(*scheme), message);
    }
    for scheme in &software_rsa.schemes {
        assert_signature(&software_rsa, SignatureScheme::from(*scheme), message);
    }
    assert_signature(&ecdsa, SignatureScheme::ECDSA_NISTP256_SHA256, message);
    assert!((ecdsa.sign)(SignatureScheme::RSA_PSS_SHA256, message).is_none());
}

fn fixture(variable: &str) -> PlatformIdentity {
    let reference = env::var(variable).expect("missing Windows certificate fixture reference");
    let identity = acquire(&reference.to_ascii_lowercase())
        .unwrap_or_else(|_| panic!("could not acquire fixture {variable}"));
    assert!(identity.expires_at_ms > 0);
    identity
}

fn assert_signature(identity: &PlatformIdentity, scheme: SignatureScheme, message: &[u8]) {
    assert!(identity.schemes.contains(&u16::from(scheme)));
    let signature = (identity.sign)(scheme, message).expect("CNG signing failed");
    let leaf = identity.chain.first().expect("public leaf");
    let provider = ring::default_provider();
    let (_, algorithms) = provider
        .signature_verification_algorithms
        .mapping
        .iter()
        .find(|(candidate, _)| *candidate == scheme)
        .expect("independent signature verifier for this scheme");

    // The Windows-provided public key is independent of the CNG signing handle.
    let verified = unsafe {
        let context =
            CertCreateCertificateContext(X509_ASN_ENCODING, leaf.as_ptr(), leaf.len() as u32);
        assert!(!context.is_null());
        let public_key = (*(*context).pCertInfo).SubjectPublicKeyInfo.PublicKey;
        let key = slice::from_raw_parts(public_key.pbData, public_key.cbData as usize);
        let verified = algorithms
            .iter()
            .any(|algorithm| algorithm.verify_signature(key, message, &signature).is_ok());
        CertFreeCertificateContext(context);
        verified
    };
    assert!(
        verified,
        "the selected certificate must verify the signature"
    );
}
