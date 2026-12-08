use argon2::{Algorithm, Argon2, Block, Params, Version};
use zeroize::Zeroizing;

pub fn derive_envelope_key(
    password: &[u8],
    salt: &[u8; 16],
    ops_limit: u32,
    memory_bytes: usize,
    output_bytes: usize,
) -> Option<Zeroizing<[u8; 32]>> {
    // Match PasswordEnvelopeKdfV1Schema and validate before allocating Argon2
    // memory. The caller passes the original UTF-8 bytes, including any BOM.
    if (ops_limit, memory_bytes, output_bytes) != (3, 64 * 1024 * 1024, 32)
        || !(15..=1024).contains(&password.len())
    {
        return None;
    }
    if std::str::from_utf8(password)
        .ok()?
        .chars()
        .nth(14)
        .is_none()
    {
        return None;
    }
    let params = Params::new(
        (memory_bytes / 1024) as u32,
        ops_limit,
        1,
        Some(output_bytes),
    )
    .ok()?;
    let mut memory = Zeroizing::new(vec![Block::default(); params.block_count()]);
    let mut out = Zeroizing::new([0; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into_with_memory(password, salt, &mut out[..], &mut memory[..])
        .ok()?;
    Some(out)
}
