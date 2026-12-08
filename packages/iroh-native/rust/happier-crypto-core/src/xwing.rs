use ml_kem::{
    Decapsulate, KeyExport,
    ml_kem_768::{Ciphertext, DecapsulationKey, EncapsulationKey},
};
use sha3::{
    Sha3_256, Shake256,
    digest::{Digest, ExtendableOutput, Update, XofReader},
};
use subtle::ConstantTimeEq;
use zeroize::{Zeroize, Zeroizing};

use crate::{aead, box_bundle, digest};

const ML_KEM_PUBLIC_KEY_BYTES: usize = 1184;
const ML_KEM_CIPHERTEXT_BYTES: usize = 1088;
pub const PUBLIC_KEY_BYTES: usize = ML_KEM_PUBLIC_KEY_BYTES + 32;
pub const CIPHERTEXT_BYTES: usize = ML_KEM_CIPHERTEXT_BYTES + 32;
const BOX_DOMAIN: &[u8] = b"happier:box-other:xwing-draft11:v1\0";

struct Recipient {
    ml_kem: DecapsulationKey,
    x25519: Zeroizing<[u8; 32]>,
}

impl Recipient {
    fn from_seed(seed: &[u8; 32]) -> Self {
        // draft-connolly-cfrg-xwing-kem-11, section 5.2.
        let mut expanded = Zeroizing::new([0; 96]);
        let mut shake = Shake256::default();
        shake.update(seed);
        shake.finalize_xof().read(&mut expanded[..]);

        let ml_kem_seed = Zeroizing::new(ml_kem::Seed::try_from(&expanded[..64]).unwrap());
        Self {
            ml_kem: DecapsulationKey::from_seed(*ml_kem_seed),
            x25519: Zeroizing::new(expanded[64..].try_into().unwrap()),
        }
    }

    fn public_key(&self) -> [u8; PUBLIC_KEY_BYTES] {
        let mut public = [0; PUBLIC_KEY_BYTES];
        public[..ML_KEM_PUBLIC_KEY_BYTES]
            .copy_from_slice(self.ml_kem.encapsulation_key().to_bytes().as_ref());
        public[ML_KEM_PUBLIC_KEY_BYTES..].copy_from_slice(&box_bundle::public_key(&self.x25519));
        public
    }

    fn decapsulate(&self, ciphertext: &[u8; CIPHERTEXT_BYTES]) -> Option<Zeroizing<[u8; 32]>> {
        let x_ciphertext = ciphertext[ML_KEM_CIPHERTEXT_BYTES..].try_into().ok()?;
        let x_secret = box_bundle::shared_secret(&self.x25519, x_ciphertext)?;
        let x_public = box_bundle::public_key(&self.x25519);
        let ml_ciphertext = Ciphertext::try_from(&ciphertext[..ML_KEM_CIPHERTEXT_BYTES]).ok()?;
        let mut ml_secret = self.ml_kem.decapsulate(&ml_ciphertext);
        let secret = combine(&ml_secret, &x_secret, x_ciphertext, &x_public);
        ml_secret.zeroize();
        Some(secret)
    }
}

pub fn public_key(seed: &[u8; 32]) -> [u8; PUBLIC_KEY_BYTES] {
    Recipient::from_seed(seed).public_key()
}

/// Expects 64 fresh random bytes, with independent ML-KEM and X25519 halves.
pub fn encapsulate(
    public: &[u8; PUBLIC_KEY_BYTES],
    entropy: &[u8; 64],
) -> Option<([u8; CIPHERTEXT_BYTES], Zeroizing<[u8; 32]>)> {
    let x_public = public[ML_KEM_PUBLIC_KEY_BYTES..].try_into().ok()?;
    let x_ephemeral = entropy[32..].try_into().ok()?;
    let x_secret = box_bundle::shared_secret(x_ephemeral, x_public)?;
    let x_ciphertext = box_bundle::public_key(x_ephemeral);

    let ml_public = public[..ML_KEM_PUBLIC_KEY_BYTES].try_into().ok()?;
    let ml_key = EncapsulationKey::new(&ml_public).ok()?;
    let mut ml_entropy = ml_kem::B32::try_from(&entropy[..32]).ok()?;
    let (ml_ciphertext, mut ml_secret) = ml_key.encapsulate_deterministic(&ml_entropy);
    ml_entropy.zeroize();
    let secret = combine(&ml_secret, &x_secret, &x_ciphertext, x_public);
    ml_secret.zeroize();

    let mut ciphertext = [0; CIPHERTEXT_BYTES];
    ciphertext[..ML_KEM_CIPHERTEXT_BYTES].copy_from_slice(&ml_ciphertext);
    ciphertext[ML_KEM_CIPHERTEXT_BYTES..].copy_from_slice(&x_ciphertext);
    Some((ciphertext, secret))
}

pub fn decapsulate(
    seed: &[u8; 32],
    ciphertext: &[u8; CIPHERTEXT_BYTES],
) -> Option<Zeroizing<[u8; 32]>> {
    Recipient::from_seed(seed).decapsulate(ciphertext)
}

fn combine(ml: &[u8], x: &[u8; 32], ct: &[u8; 32], pk: &[u8; 32]) -> Zeroizing<[u8; 32]> {
    let mut hash = Sha3_256::new();
    Digest::update(&mut hash, ml);
    Digest::update(&mut hash, x);
    Digest::update(&mut hash, ct);
    Digest::update(&mut hash, pk);
    Digest::update(&mut hash, [0x5c, 0x2e, 0x2f, 0x2f, 0x5e, 0x5c]);
    Zeroizing::new(hash.finalize().into())
}

fn box_material(
    shared: &[u8; 32],
    purpose: &str,
    ciphertext: &[u8; CIPHERTEXT_BYTES],
    public: &[u8; PUBLIC_KEY_BYTES],
    context: &[u8],
) -> Option<Zeroizing<[u8; 64]>> {
    if purpose.is_empty() || purpose.as_bytes().contains(&0) {
        return None;
    }
    Some(digest::hmac_sha512(
        shared,
        &[
            BOX_DOMAIN,
            purpose.as_bytes(),
            b"\0",
            ciphertext,
            public,
            &digest::sha256(context),
        ],
    ))
}

pub fn seal(
    public: &[u8; PUBLIC_KEY_BYTES],
    entropy: &[u8; 64],
    purpose: &str,
    context: &[u8],
    plaintext: &[u8],
) -> Option<Vec<u8>> {
    let (ciphertext, shared) = encapsulate(public, entropy)?;
    let material = box_material(&shared, purpose, &ciphertext, public, context)?;
    let boxed = aead::seal_secretbox(
        material[..32].try_into().ok()?,
        material[32..56].try_into().ok()?,
        plaintext,
    )?;
    let mut envelope = Vec::with_capacity(1 + CIPHERTEXT_BYTES + boxed.len());
    envelope.push(2);
    envelope.extend_from_slice(&ciphertext);
    envelope.extend(boxed);
    Some(envelope)
}

pub fn open(
    seed: &[u8; 32],
    expected_public: &[u8; PUBLIC_KEY_BYTES],
    purpose: &str,
    context: &[u8],
    envelope: &[u8],
) -> Option<Zeroizing<Vec<u8>>> {
    let [2, body @ ..] = envelope else {
        return None;
    };
    let (ciphertext, boxed) = body.split_at_checked(CIPHERTEXT_BYTES)?;
    if boxed.len() < 16 {
        return None;
    }
    let ciphertext = ciphertext.try_into().ok()?;
    let recipient = Recipient::from_seed(seed);
    let public = recipient.public_key();
    if !bool::from(public.ct_eq(expected_public)) {
        return None;
    }
    let shared = recipient.decapsulate(ciphertext)?;
    let material = box_material(&shared, purpose, ciphertext, &public, context)?;
    aead::open_secretbox(
        material[..32].try_into().ok()?,
        material[32..56].try_into().ok()?,
        boxed,
    )
}
