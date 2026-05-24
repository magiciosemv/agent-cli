use anchor_lang::prelude::*;
use anchor_spl::token::TokenAccount;

use crate::errors::NexumError;
use crate::state::{ExecutionRecord, ProverProfile, TaskState, TaskStatus};

#[derive(Accounts)]
#[instruction(cycle: u64)]
pub struct RecordExecutionV2<'info> {
    /// The lease prover for this task.
    #[account(mut)]
    pub prover: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.status == TaskStatus::Active @ NexumError::TaskNotActive,
        constraint = task_state.lease_prover == prover.key() @ NexumError::NotLeaseProver,
    )]
    pub task_state: Account<'info, TaskState>,

    #[account(
        init,
        payer = prover,
        space = 8 + ExecutionRecord::INIT_SPACE,
        seeds = [b"exec", task_state.key().as_ref(), cycle.to_le_bytes().as_ref()],
        bump,
    )]
    pub execution_record: Account<'info, ExecutionRecord>,

    #[account(
        mut,
        constraint = escrow.key() == task_state.escrow @ NexumError::InvalidEscrow,
    )]
    pub escrow: Account<'info, TokenAccount>,

    /// Prover profile (optional, used to unlock stake when Exhausted).
    #[account(
        mut,
        seeds = [b"prover", prover.key().as_ref()],
        bump = prover_profile.bump,
    )]
    pub prover_profile: Account<'info, ProverProfile>,

    pub system_program: Program<'info, System>,
}

#[allow(clippy::too_many_arguments)]
pub fn record_execution_v2_handler(
    ctx: Context<RecordExecutionV2>,
    cycle: u64,
    result_hash: [u8; 32],
    result_cid: String,
    tokens_used: u64,
    api_response_hash: [u8; 32],
    api_response_cid: String,
) -> Result<()> {
    require!(result_cid.len() <= 128, NexumError::ResultCidTooLong);
    require!(api_response_cid.len() <= 128, NexumError::ApiResponseCidTooLong);

    let task = &mut ctx.accounts.task_state;

    // Cycle must match executions_done (next expected cycle)
    require!(cycle == task.executions_done, NexumError::InvalidCycle);

    // Check lease expiry: if lease_expiry > 0 and executions_done >= lease_expiry,
    // the lease has expired — transition to LeaseExpired and reject execution.
    if task.lease_expiry > 0 && task.executions_done >= task.lease_expiry {
        task.status = TaskStatus::LeaseExpired;
        task.lease_prover = Pubkey::default();
        return err!(NexumError::LeaseExpired);
    }

    // Compute fee using tiered formula:
    // fee = base_fee + max(0, tokens - included) * token_rate
    // fee = min(fee, max_fee_per_execution)
    let extra_tokens = tokens_used.saturating_sub(task.included_tokens);
    let extra_cost = extra_tokens
        .checked_mul(task.token_rate)
        .ok_or(NexumError::InsufficientFunds)?;
    let raw_fee = task
        .base_fee
        .checked_add(extra_cost)
        .ok_or(NexumError::InsufficientFunds)?;
    let fee = std::cmp::min(raw_fee, task.max_fee_per_execution);

    // Check escrow has enough funds (frozen_amount must not exceed escrow balance)
    let new_frozen = task.frozen_amount.saturating_add(fee);
    require!(
        ctx.accounts.escrow.amount >= new_frozen,
        NexumError::InsufficientFunds
    );

    // Write execution record
    let task_key = task.key();
    let exec_rec = &mut ctx.accounts.execution_record;
    exec_rec.task = task_key;
    exec_rec.cycle = cycle;
    exec_rec.executed_at = Clock::get()?.unix_timestamp;
    exec_rec.result_hash = result_hash;
    exec_rec.result_cid = result_cid;
    exec_rec.prover = ctx.accounts.prover.key();
    exec_rec.fee_paid = fee;
    exec_rec.tokens_used = tokens_used;
    exec_rec.api_response_hash = api_response_hash;
    exec_rec.api_response_cid = api_response_cid;
    exec_rec.bump = ctx.bumps.execution_record;

    // Mark funds as frozen (logical lock — funds stay in escrow)
    task.frozen_amount = new_frozen;
    task.executions_done += 1;
    task.last_executed_at = Clock::get()?.unix_timestamp;
    task.prover_confirmed = true;

    // Mark as exhausted if reached max_executions
    if task.max_executions > 0 && task.executions_done >= task.max_executions {
        task.status = TaskStatus::Exhausted;

        // Unlock prover's stake using the stored locked_stake amount
        let profile = &mut ctx.accounts.prover_profile;
        profile.locked_amount = profile.locked_amount.saturating_sub(task.locked_stake);
        task.locked_stake = 0;
    }

    // Reset consecutive user failures on successful execution
    task.consecutive_user_failures = 0;

    msg!(
        "Execution V2 recorded: cycle={}, fee={}, frozen={}",
        cycle,
        fee,
        task.frozen_amount
    );

    Ok(())
}
