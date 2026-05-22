use anchor_lang::prelude::*;

use crate::errors::NexumError;
use crate::state::{TaskState, TaskStatus};

/// Record a user-caused execution failure (e.g. insufficient user balance).
/// Only the lease prover can call this. Increments consecutive_user_failures
/// and resets the timeout clock. No funds are transferred.
/// After 3 consecutive failures, the prover can call abandon_task.
#[derive(Accounts)]
pub struct RecordUserFailure<'info> {
    /// Must be the lease prover.
    #[account(mut)]
    pub prover: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.status == TaskStatus::Active @ NexumError::TaskNotActive,
        constraint = task_state.lease_prover == prover.key() @ NexumError::NotLeaseProver,
    )]
    pub task_state: Account<'info, TaskState>,
}

pub fn record_user_failure_handler(ctx: Context<RecordUserFailure>) -> Result<()> {
    let task = &mut ctx.accounts.task_state;
    let now = Clock::get()?.unix_timestamp;

    task.consecutive_user_failures = task
        .consecutive_user_failures
        .checked_add(1)
        .ok_or(NexumError::InsufficientFunds)?;
    task.last_executed_at = now;

    msg!(
        "User failure recorded. consecutive_user_failures={}, prover={}",
        task.consecutive_user_failures,
        task.lease_prover
    );

    Ok(())
}
