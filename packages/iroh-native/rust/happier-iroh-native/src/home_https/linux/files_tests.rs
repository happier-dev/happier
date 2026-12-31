use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use aws_lc_rs::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_ASN1, ECDSA_P384_SHA384_ASN1};
use rcgen::{
    BasicConstraints, CertificateParams, CertifiedIssuer, DnType, IsCa, KeyPair, PublicKeyData, SignatureAlgorithm,
    PKCS_ECDSA_P256_SHA256, PKCS_ECDSA_P384_SHA384,
};
use rustls::SignatureScheme;

use super::{acquire, paths, reference};
use crate::home_https::{inspect_managed_home_identity, IdentityError};

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        let mut unique = [0; 8];
        getrandom::fill(&mut unique).unwrap();
        let path = std::env::temp_dir().join(format!("happier-certificate-files-{:x}", u64::from_ne_bytes(unique)));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Person {
    folder: Folder,
    authority: CertifiedIssuer<'static, KeyPair>,
    keys: &'static SignatureAlgorithm,
}

fn named(name: &str) -> CertificateParams {
    let mut params = CertificateParams::default();
    params.distinguished_name.push(DnType::CommonName, name);
    params
}

impl Person {
    fn new(keys: &'static SignatureAlgorithm) -> Self {
        let mut params = named("Fixture authority");
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        let authority = CertifiedIssuer::self_signed(params, KeyPair::generate_for(keys).unwrap()).unwrap();
        Self { folder: Folder::new(), authority, keys }
    }

    fn write(&self, name: &str, contents: &str) -> PathBuf {
        let path = self.folder.0.join(name);
        fs::write(&path, contents).unwrap();
        path
    }

    /// The certificate with its authority, and the key, as a person receives them.
    fn identity(&self, name: &str, valid_for: Duration) -> (PathBuf, PathBuf, Vec<u8>) {
        let key = KeyPair::generate_for(self.keys).unwrap();
        let mut params = named(name);
        let start = SystemTime::now() - Duration::from_secs(7_200);
        params.not_before = start.into();
        params.not_after = (start + valid_for).into();
        let leaf = params.signed_by(&key, &self.authority).unwrap();
        let chain = self.write(&format!("{name}.pem"), &(leaf.pem() + &self.authority.pem()));
        (chain, self.write(&format!("{name}.key"), &key.serialize_pem()), key.der_bytes().to_vec())
    }
}

const DAY: Duration = Duration::from_secs(86_400);

fn choose(files: &[&Path]) -> Result<String, IdentityError> {
    let files: Vec<_> = files.iter().map(|path| path.to_path_buf()).collect();
    let chosen = reference(&files).unwrap();
    inspect_managed_home_identity(&chosen).map(|identity| {
        assert_eq!(identity.issuer.as_deref(), Some("Fixture authority"));
        assert!(identity.expires_at_ms > 0);
        identity.label
    })
}

#[test]
fn signs_with_the_key_of_the_persons_own_certificate_in_any_file_order() {
    for (keys, scheme, verifier) in [
        (&PKCS_ECDSA_P256_SHA256, SignatureScheme::ECDSA_NISTP256_SHA256, &ECDSA_P256_SHA256_ASN1),
        (&PKCS_ECDSA_P384_SHA384, SignatureScheme::ECDSA_NISTP384_SHA384, &ECDSA_P384_SHA384_ASN1),
    ] {
        let person = Person::new(keys);
        let (chain, key, public_key) = person.identity("Ana; laptop", DAY);
        for files in [[&chain, &key], [&key, &chain]] {
            let files = files.map(|path| path.as_path());
            assert_eq!(choose(&files), Ok("Ana; laptop".into()));
            let chosen = paths(&reference(&files.map(Path::to_path_buf)).unwrap()).unwrap();
            assert_eq!(chosen, files);
            let identity = acquire(&chosen).unwrap_or_else(|error| panic!("{error}"));
            assert_eq!(identity.chain.len(), 2);
            let signature = (identity.sign)(scheme, b"transcript").unwrap();
            UnparsedPublicKey::new(verifier, &public_key).verify(b"transcript", &signature).unwrap();
        }
        let one = person.write("both.pem", &(fs::read_to_string(&key).unwrap() + &fs::read_to_string(&chain).unwrap()));
        assert_eq!(choose(&[&one]), Ok("Ana; laptop".into()));
    }
}

#[test]
fn says_what_is_wrong_with_the_chosen_files() {
    let person = Person::new(&PKCS_ECDSA_P256_SHA256);
    let (chain, key, _) = person.identity("Ana", DAY);
    let (_, other_key, _) = person.identity("Ben", DAY);
    let (expired, expired_key, _) = person.identity("Old", Duration::from_secs(3_600));
    let unreadable = person.write("identity.p12", "not a certificate");

    assert_eq!(choose(&[&chain]), Err(IdentityError::FileWithoutKey));
    // A key with a password, as current and older tools write it.
    for (name, begin) in [
        ("current.key", "-----BEGIN ENCRYPTED PRIVATE KEY-----\n"),
        ("older.key", "-----BEGIN PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,00\n\n"),
    ] {
        let protected = person.write(name, &fs::read_to_string(&key).unwrap()
            .replace("-----BEGIN PRIVATE KEY-----\n", begin)
            .replace("END PRIVATE", if name == "current.key" { "END ENCRYPTED PRIVATE" } else { "END PRIVATE" }));
        assert_eq!(choose(&[&chain, &protected]), Err(IdentityError::FileWithoutKey), "{name}");
    }
    assert_eq!(choose(&[&chain, &other_key]), Err(IdentityError::FileInvalid));
    assert_eq!(choose(&[&key]), Err(IdentityError::FileInvalid));
    assert_eq!(choose(&[&unreadable]), Err(IdentityError::FileInvalid));
    assert_eq!(choose(&[&expired, &expired_key]), Err(IdentityError::Expired));
    fs::remove_file(&key).unwrap();
    assert_eq!(choose(&[&chain, &key]), Err(IdentityError::Unavailable));
    assert_eq!(reference(&[]), None);
    assert_eq!(reference(&[PathBuf::from("relative.pem")]), None);
}
