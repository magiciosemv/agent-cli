use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::NexumError;
use crate::state::{ProverProfile, TaskState, TaskStatus};

/// Cancel a V2 task and refund remaining escrow (minus frozen) to owner.
/// Also unlocks the Prover's locked stake.
#[derive(Accounts)]
pub struct CancelTaskV2<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.owner == owner.key() @ NexumError::NotOwner,
    )]
    pub task_state: Account<'info, TaskState>,

    #[account(
        mut,
        constraint = escrow.key() == task_state.escrow @ NexumError::InvalidEscrow,
    )]
    pub escrow: Account<'info, TokenAccount>,

    /// Owner's token account to receive the refund.
    #[account(mut)]
    pub owner_token_account: Account<'info, TokenAccount>,

    /// Prover profile to unlock stake (only if lease was assigned).
    /// Optional: not needed when task is in Bidding state with no lease.
    #[account(mut)]
    pub prover_profile: Option<Account<'info, ProverProfile>>,

    pub usdc_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn cancel_task_v2_handler(ctx: Context<CancelTaskV2>) -> Result<()> {
    // Capture account_info before mutable borrow to avoid borrow checker conflict
    let task_state_info = ctx.accounts.task_state.to_account_info();
    let task = &mut ctx.accounts.task_state;

    // Cannot cancel terminal states
    require!(
        task.status != TaskStatus::Cancelled && task.status != TaskStatus::Exhausted,
        NexumError::TaskInTerminalState
    );

    let escrow_balance = ctx.accounts.escrow.amount;
    // Refund = escrow balance - frozen_amount (frozen funds are pending settlement)
    let frozen = task.frozen_amount;
    let refund = escrow_balance.saturating_sub(frozen);

    // Transfer refund from escrow to owner
    if refund > 0 {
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
                    to: ctx.accounts.owner_token_account.to_account_info(),
                    authority: task_state_info.clone(),
                },
                signer_seeds,
            ),
            refund,
            ctx.accounts.usdc_mint.decimals,
        )?;
    }

    // Unlock prover's stake if a lease was assigned and profile is provided
    if task.lease_prover != Pubkey::default() {
        if let Some(profile) = &mut ctx.accounts.prover_profile {
            require!(profile.wallet == task.lease_prover, NexumError::NotProver);
            // Calculate how much was locked for this task
            let remaining_cycles = if task.max_executions == 0 {
                100u64
            } else {
                task.max_executions.saturating_sub(task.executions_done)
            };
            let per_cycle_fee = task.max_fee_per_execution;
            let multiplier = task.min_stake_multiplier as u64;
            let stake_for_task = per_cycle_fee
                .checked_mul(multiplier)
                .ok_or(NexumError::InsufficientFunds)?
                .checked_mul(remaining_cycles)
                .ok_or(NexumError::InsufficientFunds)?
                .checked_div(100)
                .ok_or(NexumError::InsufficientFunds)?;

            profile.locked_amount = profile.locked_amount.saturating_sub(stake_for_task);
        }
    }

    task.status = TaskStatus::Cancelled;

    msg!(
        "V2 task cancelled. Refunded: {}, frozen retained: {}",
        refund,
        frozen
    );

    Ok(())
}
