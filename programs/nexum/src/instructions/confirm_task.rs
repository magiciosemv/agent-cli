use anchor_lang::prelude::*;

use crate::errors::NexumError;
use crate::state::{TaskState, TaskStatus};

#[derive(Accounts)]
pub struct ConfirmTask<'info> {
    /// Prover confirming the task (must be lease_prover).
    #[account(mut)]
    pub prover: Signer<'info>,

    /// The task being confirmed (must be Active and not yet confirmed).
    #[account(
        mut,
        constraint = task_state.status == TaskStatus::Active @ NexumError::TaskNotActive,
        constraint = task_state.lease_prover == prover.key() @ NexumError::NotLeaseProver,
        constraint = !task_state.prover_confirmed @ NexumError::TaskNotBidding,
    )]
    pub task_state: Account<'info, TaskState>,
}

pub fn confirm_task_handler(ctx: Context<ConfirmTask>) -> Result<()> {
    let task = &mut ctx.accounts.task_state;
    task.prover_confirmed = true;

    msg!(
        "Task confirmed by prover {}. Timeout clock started.",
        task.lease_prover
    );

    Ok(())
}
