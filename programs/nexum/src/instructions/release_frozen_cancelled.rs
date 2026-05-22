use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::NexumError;
use crate::state::TaskState;

/// Release frozen funds from a cancelled task back to the owner.
/// Permissionless — anyone can call after the freeze window expires.
/// This handles the case where cancel_task_v2 left frozen funds in escrow.
#[derive(Accounts)]
pub struct ReleaseFrozenCancelled<'info> {
    /// Anyone can trigger the release (permissionless).
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.status == crate::state::TaskStatus::Cancelled @ NexumError::TaskNotCancelled,
    )]
    pub task_state: Account<'info, TaskState>,

    #[account(
        mut,
        constraint = escrow.key() == task_state.escrow @ NexumError::InvalidEscrow,
    )]
    pub escrow: Account<'info, TokenAccount>,

    /// Owner's token account to receive the recovered frozen funds.
    #[account(
        mut,
        constraint = owner_token_account.owner == task_state.owner @ NexumError::NotOwner,
    )]
    pub owner_token_account: Account<'info, TokenAccount>,

    pub usdc_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

/// Freeze window duration in seconds (1 hour).
const FREEZE_WINDOW_SECONDS: i64 = 3600;

pub fn release_frozen_cancelled_handler(ctx: Context<ReleaseFrozenCancelled>) -> Result<()> {
    let task_state_info = ctx.accounts.task_state.to_account_info();
    let task = &mut ctx.accounts.task_state;

    require!(task.frozen_amount > 0, NexumError::NoFrozenAmount);

    // Check freeze window has expired
    let now = Clock::get()?.unix_timestamp;
    require!(
        now >= task.last_executed_at + FREEZE_WINDOW_SECONDS,
        NexumError::FreezeWindowNotExpired
    );

    let released = task.frozen_amount;

    // Transfer frozen funds from escrow to owner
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
        released,
        ctx.accounts.usdc_mint.decimals,
    )?;

    task.frozen_amount = 0;

    msg!(
        "Frozen funds recovered from cancelled task: {} → owner {}",
        released,
        task.owner
    );

    Ok(())
}
