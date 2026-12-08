#![forbid(unsafe_code)]

//! Native byte-level cryptography for the protocol's existing wire formats.
//! Callers own the borrowed secret buffers. Returned secrets and opened content
//! own zeroizing storage. Entropy is supplied by the platform at each seal.

pub mod aead;
pub mod base64;
pub mod box_bundle;
pub mod content;
pub mod data_key;
pub mod digest;
pub mod password;
pub mod signing;
pub mod xwing;
