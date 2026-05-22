use anchor_lang::prelude::*;

use crate::state::ProverReputation;

/// Reputation events that affect the score.
pub enum ReputationEvent {
    /// Successful execution.
    Success,
    /// Prover timed out.
    Timeout,
    /// Challenge lost (Prover found guilty).
    ChallengeLost,
    /// Challenge won (Prover found innocent). No score change per PRD §6.2.
    ChallengeWon,
    /// Task abandoned (user-caused, no penalty).
    Abandon,
}

/// Soft cap: above this score, success only adds +1 instead of +2.
const REPUTATION_SOFT_CAP: i64 = 150;

/// Update reputation score and counters based on an event.
pub fn update_reputation(rep: &mut ProverReputation, event: ReputationEvent) {
    let now = Clock::get()
        .ok()
        .map(|c| c.unix_timestamp)
        .unwrap_or(0);

    match event {
        ReputationEvent::Success => {
            rep.total_executions += 1;
            rep.successful_executions += 1;
            // Soft cap: above 150, each success only adds +1
            let delta = if rep.score >= REPUTATION_SOFT_CAP { 1 } else { 2 };
            rep.score += delta;
        }
        ReputationEvent::Timeout => {
            rep.timeout_count += 1;
            rep.score = (rep.score - 10).max(0);
        }
        ReputationEvent::ChallengeLost => {
            rep.challenge_count += 1;
            rep.challenge_lost += 1;
            rep.score = (rep.score - 25).max(0);
        }
        ReputationEvent::ChallengeWon => {
            rep.challenge_count += 1;
            // PRD §6.2: no score change for winning a dispute
        }
        ReputationEvent::Abandon => {
            rep.abandon_count += 1;
            // No score change for user-caused abandon
        }
    }

    rep.last_updated_at = now;
}
