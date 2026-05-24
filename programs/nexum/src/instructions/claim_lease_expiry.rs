use anchor_lang::prelude::*;

use crate::errors::NexumError;
use crate::state::{ProverProfile, TaskState, TaskStatus};

/// Permissionless instruction to transition a task from Active to ReBidding
/// when the lease has expired (executions_done >= lease_expiry).
/// Unlocks prover's stake and handles max-runs decrement.
#[derive(Accounts)]
pub struct ClaimLeaseExpiry<'info> {
    /// Anyone can trigger (permissionless).
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(mut)]
    pub task_state: Account<'info, TaskState>,

    /// Prover profile to unlock stake.
    #[account(
        mut,
        constraint = prover_profile.wallet == task_state.lease_prover @ NexumError::NotProver,
    )]
    pub prover_profile: Account<'info, ProverProfile>,
}

pub fn claim_lease_expiry_handler(ctx: Context<ClaimLeaseExpiry>) -> Result<()> {
    let task = &mut ctx.accounts.task_state;

    require!(
        task.status == TaskStatus::Active,
        NexumError::TaskNotActive
    );

    require!(
        task.lease_expiry > 0 && task.executions_done >= task.lease_expiry,
        NexumError::NotTimedOut
    );

    // Unlock prover's stake using stored locked_stake
    let profile = &mut ctx.accounts.prover_profile;
    profile.locked_amount = profile.locked_amount.saturating_sub(task.locked_stake);
    let unlocked = task.locked_stake;
    task.locked_stake = 0;

    // Handle max-runs decrement
    if task.max_executions > 0 {
        task.max_executions = task.max_executions.saturating_sub(task.lease_cycles);
        if task.max_executions == 0 {
            // Task completed
            task.status = TaskStatus::Exhausted;
            task.lease_prover = Pubkey::default();
            task.prover_confirmed = false;
            task.assigned_at = 0;

            msg!(
                "Lease expired. Task exhausted (max_runs reached 0). Stake unlocked: {}",
                unlocked
            );
            return Ok(());
        }
    }

    // Return to hall (ReBidding)
    task.status = TaskStatus::ReBidding;
    task.lease_prover = Pubkey::default();
    task.prover_confirmed = false;
    task.assigned_at = 0;

    msg!(
        "Lease expired. Task → ReBidding. max_runs remaining: {}. Stake unlocked: {}",
        task.max_executions,
        unlocked
    );

    Ok(())
}
