use anchor_lang::prelude::*;

use crate::errors::NexumError;
use crate::state::{Bid, ProverProfile, TaskState, TaskStatus};

#[derive(Accounts)]
pub struct PlaceBid<'info> {
    /// Prover placing the bid (signer).
    #[account(mut)]
    pub prover: Signer<'info>,

    /// The task being bid on (must be Bidding or ReBidding).
    #[account(
        mut,
        constraint = task_state.status == TaskStatus::Bidding
            || task_state.status == TaskStatus::ReBidding
            @ NexumError::TaskNotBidding,
    )]
    pub task_state: Account<'info, TaskState>,

    /// Bid PDA: unique per (task, prover) pair.
    #[account(
        init,
        payer = prover,
        space = 8 + Bid::INIT_SPACE,
        seeds = [b"bid", task_state.key().as_ref(), prover.key().as_ref()],
        bump,
    )]
    pub bid: Account<'info, Bid>,

    /// Prover profile (must exist and be active).
    #[account(
        constraint = prover_profile.wallet == prover.key() @ NexumError::NotProver,
        constraint = prover_profile.is_active @ NexumError::TaskNotActive,
    )]
    pub prover_profile: Account<'info, ProverProfile>,

    pub system_program: Program<'info, System>,
}

pub fn place_bid_handler(ctx: Context<PlaceBid>) -> Result<()> {
    let bid = &mut ctx.accounts.bid;
    bid.task_state = ctx.accounts.task_state.key();
    bid.prover = ctx.accounts.prover.key();
    bid.created_at = Clock::get()?.unix_timestamp;

    msg!(
        "Bid placed by {} for task {}",
        bid.prover,
        bid.task_state
    );

    Ok(())
}
