use anchor_lang::prelude::*;
use anchor_spl::token::{self, Token, TokenAccount, Transfer};

use crate::errors::NexumError;
use crate::state::*;

#[derive(Accounts)]
pub struct CancelAndRefund<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.owner == owner.key() @ NexumError::NotOwner,
        constraint = task_state.status == TaskStatus::Active || task_state.status == TaskStatus::Paused @ NexumError::TaskInTerminalState,
    )]
    pub task_state: Account<'info, TaskState>,

    #[account(
        mut,
        constraint = escrow.key() == task_state.escrow @ NexumError::InvalidEscrow,
    )]
    pub escrow: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = owner_token_account.owner == owner.key(),
        constraint = owner_token_account.mint == escrow.mint,
    )]
    pub owner_token_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

pub fn cancel_and_refund_handler(ctx: Context<CancelAndRefund>) -> Result<()> {
    let escrow_balance = ctx.accounts.escrow.amount;

    // Transfer all remaining funds from escrow back to the owner
    if escrow_balance > 0 {
        let seeds: &[&[u8]] = &[
            b"task",
            ctx.accounts.task_state.owner.as_ref(),
            &ctx.accounts.task_state.user_seed,
            &[ctx.accounts.task_state.bump],
        ];
        let signer_seeds = &[seeds];

        let cpi_accounts = Transfer {
            from: ctx.accounts.escrow.to_account_info(),
            to: ctx.accounts.owner_token_account.to_account_info(),
            authority: ctx.accounts.task_state.to_account_info(),
        };
        let cpi_program = ctx.accounts.token_program.to_account_info();
        let cpi_ctx = CpiContext::new_with_signer(cpi_program, cpi_accounts, signer_seeds);
        token::transfer(cpi_ctx, escrow_balance)?;
    }

    // Mark task as cancelled (account preserved for history)
    ctx.accounts.task_state.status = TaskStatus::Cancelled;

    Ok(())
}
