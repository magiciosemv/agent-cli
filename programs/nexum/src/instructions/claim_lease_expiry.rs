use anchor_lang::prelude::*;

use crate::errors::NexumError;
use crate::state::{TaskState, TaskStatus};

/// Permissionless instruction to transition a task from Active to ReBidding
/// when the lease has expired (executions_done >= lease_expiry).
/// No funds are transferred. The lease_prover is cleared.
#[derive(Accounts)]
pub struct ClaimLeaseExpiry<'info> {
    #[account(mut)]
    pub task_state: Account<'info, TaskState>,
}

pub fn claim_lease_expiry_handler(ctx: Context<ClaimLeaseExpiry>) -> Result<()> {
    let task = &mut ctx.accounts.task_state;

    require!(
        task.status == TaskStatus::Active,
        NexumError::TaskNotActive
    );

    require!(
        task.lease_expiry > 0 && task.executions_done >= task.lease_expiry,
        NexumError::TaskNotActive // reuse error — "not yet expired"
    );

    task.status = TaskStatus::ReBidding;
    task.lease_prover = Pubkey::default();

    msg!(
        "Lease expired. executions_done={}, lease_expiry={}, task → ReBidding",
        task.executions_done,
        task.lease_expiry
    );

    Ok(())
}
