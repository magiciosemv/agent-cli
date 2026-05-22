use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::NexumError;
use crate::reputation::{update_reputation, ReputationEvent};
use crate::state::{ProverProfile, ProverReputation, TaskState, TaskStatus};

/// Minimum consecutive user failures before prover can abandon.
const ABANDON_THRESHOLD: u8 = 3;

#[derive(Accounts)]
pub struct AbandonTask<'info> {
    /// Must be the lease prover.
    #[account(mut)]
    pub prover: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.status == TaskStatus::Active @ NexumError::TaskNotActive,
        constraint = task_state.lease_prover == prover.key() @ NexumError::NotLeaseProver,
    )]
    pub task_state: Account<'info, TaskState>,

    #[account(
        mut,
        constraint = escrow.key() == task_state.escrow @ NexumError::InvalidEscrow,
    )]
    pub escrow: Account<'info, TokenAccount>,

    /// Owner's token account to receive frozen funds.
    #[account(mut)]
    pub owner_token_account: Account<'info, TokenAccount>,

    /// Prover profile to unlock stake.
    #[account(
        mut,
        constraint = prover_profile.wallet == prover.key() @ NexumError::NotProver,
    )]
    pub prover_profile: Account<'info, ProverProfile>,

    /// Prover reputation (abandon event = no penalty).
    #[account(
        mut,
        constraint = prover_reputation.prover == prover.key() @ NexumError::NotProver,
    )]
    pub prover_reputation: Account<'info, ProverReputation>,

    pub usdc_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

pub fn abandon_task_handler(ctx: Context<AbandonTask>) -> Result<()> {
    let task = &mut ctx.accounts.task_state;

    // Check: consecutive_user_failures >= 3
    require!(
        task.consecutive_user_failures >= ABANDON_THRESHOLD,
        NexumError::AbandonThresholdNotMet
    );

    // Capture account_info before mutable borrows
    let escrow_info = ctx.accounts.escrow.to_account_info();
    let task_state_info = task.to_account_info();

    // Refund frozen_amount to owner (if any)
    let frozen = task.frozen_amount;
    if frozen > 0 {
        let task_seeds = &[
            b"task".as_ref(),
            task.owner.as_ref(),
            task.user_seed.as_ref(),
            &[task.bump],
        ];
        let task_signer_seeds = &[&task_seeds[..]];

        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: escrow_info.clone(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.owner_token_account.to_account_info(),
                    authority: task_state_info.clone(),
                },
                task_signer_seeds,
            ),
            frozen,
            ctx.accounts.usdc_mint.decimals,
        )?;
        task.frozen_amount = 0;
    }

    // Unlock prover's stake
    let profile = &mut ctx.accounts.prover_profile;
    let remaining_cycles = if task.max_executions == 0 {
        100u64
    } else {
        task.max_executions.saturating_sub(task.executions_done)
    };
    let multiplier = task.min_stake_multiplier as u64;
    let per_task_stake = task
        .max_fee_per_execution
        .checked_mul(multiplier)
        .ok_or(NexumError::InsufficientFunds)?
        .checked_mul(remaining_cycles)
        .ok_or(NexumError::InsufficientFunds)?
        .checked_div(100)
        .ok_or(NexumError::InsufficientFunds)?;

    profile.locked_amount = profile.locked_amount.saturating_sub(per_task_stake);

    // Update reputation: Abandon (no score change)
    let reputation = &mut ctx.accounts.prover_reputation;
    update_reputation(reputation, ReputationEvent::Abandon);

    // Task → Cancelled
    task.status = TaskStatus::Cancelled;
    task.lease_prover = Pubkey::default();

    msg!(
        "Prover abandoned task. Frozen {} refunded to owner. Stake unlocked: {}",
        frozen,
        per_task_stake
    );

    Ok(())
}
