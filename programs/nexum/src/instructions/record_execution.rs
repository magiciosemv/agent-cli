use anchor_lang::prelude::*;
use anchor_spl::token::{transfer, Token, TokenAccount, Transfer};

use crate::errors::NexumError;
use crate::state::{ExecutionRecord, TaskState, TaskStatus};

#[derive(Accounts)]
pub struct RecordExecution<'info> {
    #[account(mut)]
    pub prover: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.status == TaskStatus::Active @ NexumError::TaskNotActive,
        constraint = task_state.prover == prover.key() @ NexumError::NotProver,
    )]
    pub task_state: Account<'info, TaskState>,

    #[account(
        init,
        payer = prover,
        space = 8 + ExecutionRecord::INIT_SPACE,
        seeds = [b"exec", task_state.key().as_ref(), task_state.executions_done.to_le_bytes().as_ref()],
        bump,
    )]
    pub execution_record: Account<'info, ExecutionRecord>,

    #[account(
        mut,
        constraint = escrow.key() == task_state.escrow @ NexumError::InvalidEscrow,
    )]
    pub escrow: Account<'info, TokenAccount>,

    #[account(mut)]
    pub prover_token_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn record_execution_handler(
    ctx: Context<RecordExecution>,
    cycle: u64,
    result_hash: [u8; 32],
    result_cid: String,
    tokens_used: u64,
    api_response_hash: [u8; 32],
    api_response_cid: String,
) -> Result<()> {
    // 1. Validate lengths
    require!(result_cid.len() <= 128, NexumError::ResultCidTooLong);
    require!(api_response_cid.len() <= 128, NexumError::ApiResponseCidTooLong);

    let task_state = &ctx.accounts.task_state;

    // 2. Validate cycle matches on-chain executions_done
    require!(cycle == task_state.executions_done, NexumError::InvalidCycle);

    // 3. Compute tiered fee
    let fee = compute_fee(
        task_state.base_fee,
        task_state.included_tokens,
        task_state.token_rate,
        task_state.max_fee_per_execution,
        tokens_used,
    );

    // 4. Validate escrow balance >= computed fee
    require!(
        ctx.accounts.escrow.amount >= fee,
        NexumError::InsufficientFunds
    );

    // 5. CPI transfer fee from escrow to prover_token_account
    //    Escrow is owned by the TaskState PDA, so we sign with its seeds.
    let seeds: &[&[u8]] = &[
        b"task",
        task_state.owner.as_ref(),
        &task_state.user_seed,
        &[task_state.bump],
    ];
    let signer_seeds = &[seeds];

    transfer(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.escrow.to_account_info(),
                to: ctx.accounts.prover_token_account.to_account_info(),
                authority: ctx.accounts.task_state.to_account_info(),
            },
            signer_seeds,
        ),
        fee,
    )?;

    // 6. Populate ExecutionRecord
    let execution_record = &mut ctx.accounts.execution_record;
    execution_record.task = ctx.accounts.task_state.key();
    execution_record.cycle = task_state.executions_done;
    execution_record.executed_at = Clock::get()?.unix_timestamp;
    execution_record.result_hash = result_hash;
    execution_record.result_cid = result_cid;
    execution_record.prover = ctx.accounts.prover.key();
    execution_record.fee_paid = fee;
    execution_record.tokens_used = tokens_used;
    execution_record.api_response_hash = api_response_hash;
    execution_record.api_response_cid = api_response_cid;
    execution_record.bump = ctx.bumps.execution_record;

    // 7. Increment executions_done
    let task_state = &mut ctx.accounts.task_state;
    task_state.executions_done += 1;

    // 8. Auto-Exhaust: if max_executions > 0 and we've reached the limit
    if task_state.max_executions > 0
        && task_state.executions_done >= task_state.max_executions
    {
        task_state.status = TaskStatus::Exhausted;
    }

    Ok(())
}

/// Compute the execution fee using the tiered pricing formula.
/// fee = min(base_fee + max(0, tokens_used - included_tokens) * token_rate, max_fee_per_execution)
///
/// When token_rate == 0, degenerates to flat-fee mode: fee = base_fee.
fn compute_fee(
    base_fee: u64,
    included_tokens: u64,
    token_rate: u64,
    max_fee_per_execution: u64,
    tokens_used: u64,
) -> u64 {
    if token_rate == 0 {
        return base_fee;
    }

    let overage_tokens = tokens_used.saturating_sub(included_tokens);
    // Use u128 for intermediate multiplication to avoid overflow
    let overage_fee = (overage_tokens as u128)
        .checked_mul(token_rate as u128)
        .unwrap_or(u128::MAX);
    let total = (base_fee as u128).saturating_add(overage_fee);
    let capped = total.min(max_fee_per_execution as u128);

    capped as u64
}
