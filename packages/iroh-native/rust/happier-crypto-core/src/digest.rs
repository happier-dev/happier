use aws_lc_rs::{digest, hkdf, hmac};
use zeroize::Zeroizing;

pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    digest::digest(&digest::SHA256, bytes)
        .as_ref()
        .try_into()
        .unwrap()
}

pub struct Sha256(digest::Context);

impl Default for Sha256 {
    fn default() -> Self {
        Self(digest::Context::new(&digest::SHA256))
    }
}

impl Sha256 {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn update(&mut self, bytes: &[u8]) {
        self.0.update(bytes);
    }

    pub fn finish(self) -> [u8; 32] {
        self.0.finish().as_ref().try_into().unwrap()
    }
}

struct OutputLength(usize);

impl hkdf::KeyType for OutputLength {
    fn len(&self) -> usize {
        self.0
    }
}

pub fn hkdf_sha512(
    ikm: &[u8],
    salt: &[u8],
    info: &[u8],
    length: usize,
) -> Option<Zeroizing<Vec<u8>>> {
    let prk = hkdf::Salt::new(hkdf::HKDF_SHA512, salt).extract(ikm);
    let info = [info];
    let expanded = prk.expand(&info, OutputLength(length)).ok()?;
    let mut output = Zeroizing::new(vec![0; length]);
    expanded.fill(&mut output).ok()?;
    Some(output)
}

pub(crate) fn hmac_sha512(key: &[u8], parts: &[&[u8]]) -> Zeroizing<[u8; 64]> {
    let mut signer = hmac::Context::with_key(&hmac::Key::new(hmac::HMAC_SHA512, key));
    for part in parts {
        signer.update(part);
    }
    Zeroizing::new(signer.sign().as_ref().try_into().unwrap())
}

pub fn derive_key(master: &[u8; 32], usage: &str, path: &[&str]) -> Zeroizing<[u8; 32]> {
    let usage = format!("{usage} Master Seed");
    let mut state = hmac_sha512(usage.as_bytes(), &[master]);
    for label in path {
        state = hmac_sha512(&state[32..], &[&[0], label.as_bytes()]);
    }
    Zeroizing::new(state[..32].try_into().unwrap())
}

pub fn derive_child(content_root: &[u8; 32], label: &str) -> Zeroizing<[u8; 32]> {
    let material = hmac_sha512(content_root, &[label.as_bytes()]);
    Zeroizing::new(material[..32].try_into().unwrap())
}
