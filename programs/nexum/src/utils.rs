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

/// Parse a 5-field cron expression and return the interval in seconds.
///
/// Supports:
///   - `*/N` in minute field → N minutes
///   - `M/N` in minute field → N minutes
///   - `H` in minute + `*/N` in hour field → N hours
///   - Fallback → 3600 (1 hour)
pub fn parse_cron_interval_seconds(schedule: &str) -> i64 {
    let fields: Vec<&str> = schedule.split_whitespace().collect();
    if fields.len() < 2 {
        return 3600;
    }
    let minute_field = fields[0];
    let hour_field = fields[1];

    // */N or M/N in minute field → N minutes
    if let Some(stripped) = minute_field.strip_prefix("*/") {
        if let Ok(n) = stripped.parse::<i64>() {
            if n > 0 {
                return n * 60;
            }
        }
    }
    if minute_field.contains('/') {
        let parts: Vec<&str> = minute_field.split('/').collect();
        if parts.len() == 2 {
            if let Ok(n) = parts[1].parse::<i64>() {
                if n > 0 {
                    return n * 60;
                }
            }
        }
    }

    // */N in hour field → N hours
    if let Some(stripped) = hour_field.strip_prefix("*/") {
        if let Ok(n) = stripped.parse::<i64>() {
            if n > 0 {
                return n * 3600;
            }
        }
    }
    if hour_field.contains('/') {
        let parts: Vec<&str> = hour_field.split('/').collect();
        if parts.len() == 2 {
            if let Ok(n) = parts[1].parse::<i64>() {
                if n > 0 {
                    return n * 3600;
                }
            }
        }
    }

    // Specific minute + specific hour (no step) → daily schedule
    // e.g. "0 5 * * *" = every day at 5:00 → 86400 seconds
    if !hour_field.contains('*') && !hour_field.contains('/') {
        return 86400;
    }

    // Fallback: hourly
    3600
}
