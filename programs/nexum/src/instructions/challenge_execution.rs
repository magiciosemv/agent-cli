use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::NexumError;
use crate::state::{Dispute, ExecutionRecord, TaskState};

/// Dispute bond amount: 10 USDC (10_000_000 micro-USDC).
const DISPUTE_BOND: u64 = 10_000_000;

/// Freeze window duration in seconds (1 hour).
const FREEZE_WINDOW_SECONDS: i64 = 3600;

#[derive(Accounts)]
#[instruction(cycle: u64)]
pub struct ChallengeExecution<'info> {
    /// Anyone can challenge (permissionless).
    #[account(mut)]
    pub challenger: Signer<'info>,

    #[account(
        constraint = task_state.status == crate::state::TaskStatus::Active
            @ NexumError::TaskNotActive,
    )]
    pub task_state: Account<'info, TaskState>,

    #[account(
        constraint = execution_record.task == task_state.key() @ NexumError::InvalidEscrow,
        constraint = execution_record.cycle == cycle @ NexumError::InvalidCycle,
    )]
    pub execution_record: Account<'info, ExecutionRecord>,

    #[account(
        init,
        payer = challenger,
        space = 8 + Dispute::INIT_SPACE,
        seeds = [b"dispute", task_state.key().as_ref(), cycle.to_le_bytes().as_ref()],
        bump,
    )]
    pub dispute: Account<'info, Dispute>,

    /// Challenger's token account to pay the dispute bond.
    #[account(
        mut,
        constraint = challenger_token_account.owner == challenger.key(),
        constraint = challenger_token_account.mint == usdc_mint.key(),
    )]
    pub challenger_token_account: Account<'info, TokenAccount>,

    /// Task escrow to hold the dispute bond.
    #[account(
        mut,
        constraint = escrow.key() == task_state.escrow @ NexumError::InvalidEscrow,
    )]
    pub escrow: Account<'info, TokenAccount>,

    pub usdc_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn challenge_execution_handler(
    ctx: Context<ChallengeExecution>,
    cycle: u64,
    evidence_hash: [u8; 32],
) -> Result<()> {
    let exec = &ctx.accounts.execution_record;
    let now = Clock::get()?.unix_timestamp;

    // Check: within freeze window
    require!(
        now - exec.executed_at < FREEZE_WINDOW_SECONDS,
        NexumError::OutsideFreezeWindow
    );

    // Transfer dispute bond from challenger to escrow
    transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.challenger_token_account.to_account_info(),
                mint: ctx.accounts.usdc_mint.to_account_info(),
                to: ctx.accounts.escrow.to_account_info(),
                authority: ctx.accounts.challenger.to_account_info(),
            },
        ),
        DISPUTE_BOND,
        ctx.accounts.usdc_mint.decimals,
    )?;

    // Write dispute record
    let dispute = &mut ctx.accounts.dispute;
    dispute.execution_record = ctx.accounts.execution_record.key();
    dispute.challenger = ctx.accounts.challenger.key();
    dispute.prover = exec.prover;
    dispute.task_state = ctx.accounts.task_state.key();
    dispute.cycle = cycle;
    dispute.dispute_bond = DISPUTE_BOND;
    dispute.evidence_hash = evidence_hash;
    dispute.resolved = false;
    dispute.created_at = now;
    dispute.bump = ctx.bumps.dispute;

    msg!(
        "Dispute created: cycle={}, challenger={}, prover={}, bond={}",
        cycle,
        dispute.challenger,
        dispute.prover,
        DISPUTE_BOND
    );

    Ok(())
}
