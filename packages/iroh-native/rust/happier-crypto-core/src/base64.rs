use ::base64::{
    Engine as _,
    engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig, general_purpose::STANDARD},
};

const LENIENT: GeneralPurpose = GeneralPurpose::new(
    &::base64::alphabet::STANDARD,
    GeneralPurposeConfig::new()
        .with_decode_allow_trailing_bits(true)
        .with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

pub fn encode(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

pub fn decode_canonical(input: &[u8]) -> Result<Vec<u8>, ::base64::DecodeError> {
    STANDARD.decode(input)
}

/// The worker's historical decoder strips non-alphabet bytes and drops an
/// incomplete final sextet. Use canonical decoding for authenticated fields
/// whose text representation has to be unique.
pub fn decode_worker(input: &[u8]) -> Result<Vec<u8>, ::base64::DecodeError> {
    if let Ok(bytes) = decode_canonical(input) {
        return Ok(bytes);
    }
    let mut normalized: Vec<_> = input
        .iter()
        .copied()
        .filter(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/'))
        .collect();
    if normalized.len() % 4 == 1 {
        normalized.pop();
    }
    LENIENT.decode(normalized)
}
