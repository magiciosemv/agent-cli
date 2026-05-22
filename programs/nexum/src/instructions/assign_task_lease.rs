use anchor_lang::prelude::*;

use crate::errors::NexumError;
use crate::state::{TaskState, TaskStatus, ProverProfile, ProverReputation};

#[derive(Accounts)]
pub struct AssignTaskLease<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.owner == owner.key() @ NexumError::NotOwner,
    )]
    pub task_state: Account<'info, TaskState>,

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
    lease_cycles: u64,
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

    // Calculate per-task stake requirement:
    // per_cycle_fee = base_fee (minimum), remaining_cycles = max_executions - executions_done
    // stake_required = per_cycle_fee * min_stake_multiplier / 100 * remaining_cycles
    let remaining_cycles = if task.max_executions == 0 {
        // Unlimited: use a reasonable default (e.g., 100 cycles)
        100u64
    } else {
        task.max_executions.saturating_sub(task.executions_done)
    };

    let per_cycle_fee = task.max_fee_per_execution;
    let multiplier = task.min_stake_multiplier as u64; // 150 = 1.5x
    let stake_required = per_cycle_fee
        .checked_mul(multiplier)
        .ok_or(NexumError::InsufficientFunds)?
        .checked_mul(remaining_cycles)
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
    // lease_expiry = current cycle + lease_cycles (absolute expiry cycle)
    task.lease_expiry = task.executions_done + lease_cycles;

    msg!(
        "Lease assigned to {} with stake locked: {} (required: {})",
        prover,
        profile.locked_amount,
        stake_required
    );

    Ok(())
}
