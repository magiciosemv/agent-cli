use anchor_lang::prelude::*;

use crate::errors::NexumError;
use crate::state::{TaskState, TaskStatus};

#[derive(Accounts)]
pub struct UpdateTask<'info> {
    /// Task owner (signer).
    #[account(mut)]
    pub owner: Signer<'info>,

    /// The task to update (must be Bidding/ReBidding, owned by signer).
    #[account(
        mut,
        constraint = task_state.owner == owner.key() @ NexumError::NotOwner,
        constraint = task_state.status == TaskStatus::Bidding
            || task_state.status == TaskStatus::ReBidding
            @ NexumError::TaskNotBidding,
    )]
    pub task_state: Account<'info, TaskState>,
}

pub fn update_task_handler(
    ctx: Context<UpdateTask>,
    lease_cycles: Option<u64>,
) -> Result<()> {
    let task = &mut ctx.accounts.task_state;

    if let Some(cycles) = lease_cycles {
        // Validate: if max_executions is set, lease_cycles must not exceed it
        if task.max_executions > 0 {
            require!(cycles <= task.max_executions, NexumError::InvalidFee);
        }
        task.lease_cycles = cycles;
        msg!("Task lease_cycles updated to {}", cycles);
    }

    Ok(())
}
