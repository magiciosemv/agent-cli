use anchor_lang::prelude::*;

use crate::errors::NexumError;
use crate::state::{TaskState, TaskStatus};

#[derive(Accounts)]
pub struct SetStatus<'info> {
    pub owner: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.owner == owner.key() @ NexumError::NotOwner,
    )]
    pub task_state: Account<'info, TaskState>,
}

pub fn set_status_handler(ctx: Context<SetStatus>, new_status: TaskStatus) -> Result<()> {
    let task_state = &ctx.accounts.task_state;

    // Validate status transition:
    //   Active  -> Paused   (allowed)
    //   Paused  -> Active   (allowed)
    //   All other transitions are invalid.
    let is_valid = match (task_state.status, new_status) {
        (TaskStatus::Active, TaskStatus::Paused) => true,
        (TaskStatus::Paused, TaskStatus::Active) => true,
        _ => false,
    };

    require!(is_valid, NexumError::InvalidStatusTransition);

    let task_state = &mut ctx.accounts.task_state;
    task_state.status = new_status;

    Ok(())
}
