/// Encode a user-provided seed string into a fixed 32-byte array.
///
/// Takes the first 32 bytes of the UTF-8 representation; remaining bytes are
/// zero-padded on the right.
pub fn encode_user_seed(seed: &str) -> [u8; 32] {
    let mut seed_bytes = [0u8; 32];
    let utf8 = seed.as_bytes();
    let len = std::cmp::min(utf8.len(), 32);
    seed_bytes[..len].copy_from_slice(&utf8[..len]);
    seed_bytes
}
