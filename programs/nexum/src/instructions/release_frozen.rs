use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::NexumError;
use crate::reputation::{update_reputation, ReputationEvent};
use crate::state::{ProverReputation, TaskState};

/// Release frozen funds to the Prover after the freeze window (1 hour).
/// Transfers funds from Task Escrow to Prover's token account.
/// Anyone can call this (permissionless) once the window has expired.
#[derive(Accounts)]
pub struct ReleaseFrozen<'info> {
    /// Anyone can trigger the release (permissionless).
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(mut)]
    pub task_state: Account<'info, TaskState>,

    #[account(
        mut,
        constraint = escrow.key() == task_state.escrow @ NexumError::InvalidEscrow,
    )]
    pub escrow: Account<'info, TokenAccount>,

    /// Prover's token account to receive the released funds.
    #[account(
        mut,
        constraint = prover_token_account.owner == task_state.lease_prover @ NexumError::NotProver,
        constraint = prover_token_account.mint == usdc_mint.key() @ NexumError::InvalidEscrow,
    )]
    pub prover_token_account: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = prover_reputation.prover == task_state.lease_prover @ NexumError::NotProver,
    )]
    pub prover_reputation: Account<'info, ProverReputation>,

    pub usdc_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

/// Freeze window duration in seconds (1 hour).
const FREEZE_WINDOW_SECONDS: i64 = 3600;

pub fn release_frozen_handler(ctx: Context<ReleaseFrozen>) -> Result<()> {
    // Capture account_info before mutable borrow
    let task_state_info = ctx.accounts.task_state.to_account_info();
    let task = &mut ctx.accounts.task_state;
    let reputation = &mut ctx.accounts.prover_reputation;

    require!(task.frozen_amount > 0, NexumError::NoFrozenAmount);

    // Check freeze window has expired
    let now = Clock::get()?.unix_timestamp;
    require!(
        now >= task.last_executed_at + FREEZE_WINDOW_SECONDS,
        NexumError::FreezeWindowNotExpired
    );

    let released = task.frozen_amount;

    // Transfer frozen funds from escrow to prover
    let seeds = &[
        b"task".as_ref(),
        task.owner.as_ref(),
        task.user_seed.as_ref(),
        &[task.bump],
    ];
    let signer_seeds = &[&seeds[..]];

    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.escrow.to_account_info(),
                mint: ctx.accounts.usdc_mint.to_account_info(),
                to: ctx.accounts.prover_token_account.to_account_info(),
                authority: task_state_info.clone(),
            },
            signer_seeds,
        ),
        released,
        ctx.accounts.usdc_mint.decimals,
    )?;

    // Clear frozen amount
    task.frozen_amount = 0;

    // Update reputation: Success event for the prover
    update_reputation(reputation, ReputationEvent::Success);

    msg!(
        "Frozen funds released: {} to prover {}",
        released,
        task.lease_prover
    );

    Ok(())
}
