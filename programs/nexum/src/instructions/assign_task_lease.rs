use anchor_lang::prelude::*;

use crate::errors::NexumError;
use crate::state::{Bid, TaskState, TaskStatus, ProverProfile, ProverReputation};

#[derive(Accounts)]
pub struct AssignTaskLease<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.owner == owner.key() @ NexumError::NotOwner,
    )]
    pub task_state: Account<'info, TaskState>,

    /// The prover's bid PDA (must exist for this task).
    /// Closed after assignment (rent returned to owner).
    #[account(
        mut,
        close = owner,
        constraint = bid.task_state == task_state.key() @ NexumError::NotProver,
        constraint = bid.prover == prover_profile.wallet @ NexumError::NotProver,
    )]
    pub bid: Account<'info, Bid>,

    #[account(
        mut,
        constraint = prover_profile.is_active @ NexumError::TaskNotActive,
    )]
    pub prover_profile: Account<'info, ProverProfile>,

    #[account(
        constraint = prover_reputation.prover == prover_profile.wallet @ NexumError::NotProver,
    )]
    pub prover_reputation: Account<'info, ProverReputation>,
}

pub fn assign_task_lease_handler(
    ctx: Context<AssignTaskLease>,
    prover: Pubkey,
) -> Result<()> {
    let task = &mut ctx.accounts.task_state;
    let profile = &mut ctx.accounts.prover_profile;
    let _reputation = &ctx.accounts.prover_reputation;

    // Must be in Bidding or ReBidding status
    require!(
        task.status == TaskStatus::Bidding || task.status == TaskStatus::ReBidding,
        NexumError::TaskNotBidding
    );

    // Verify prover matches the profile
    require!(profile.wallet == prover, NexumError::NotProver);

    // Read lease_cycles from chain
    let lease_cycles = task.lease_cycles;

    // Calculate per-task stake requirement (always use lease_cycles for symmetry)
    let per_cycle_fee = task.max_fee_per_execution;
    let multiplier = task.min_stake_multiplier as u64;
    let stake_required = per_cycle_fee
        .checked_mul(multiplier)
        .ok_or(NexumError::InsufficientFunds)?
        .checked_mul(lease_cycles)
        .ok_or(NexumError::InsufficientFunds)?
        .checked_div(100)
        .ok_or(NexumError::InsufficientFunds)?;

    // Check available stake
    let available_stake = profile.stake_amount.saturating_sub(profile.locked_amount);
    require!(
        available_stake >= stake_required,
        NexumError::InsufficientAvailableStake
    );

    // Lock the stake
    profile.locked_amount = profile
        .locked_amount
        .checked_add(stake_required)
        .ok_or(NexumError::InsufficientFunds)?;

    // Assign the lease
    task.lease_prover = prover;
    task.status = TaskStatus::Active;
    task.lease_expiry = task.executions_done + lease_cycles;

    // Store locked stake for exact unlock later
    task.locked_stake = stake_required;

    // Set confirmation state
    task.prover_confirmed = false;
    task.assigned_at = Clock::get()?.unix_timestamp;

    msg!(
        "Lease assigned to {} with stake locked: {} (lease_cycles: {})",
        prover,
        stake_required,
        lease_cycles
    );

    Ok(())
}
