use anchor_lang::prelude::*;

pub mod errors;
pub mod instructions;
pub mod state;
pub mod utils;

use instructions::*;
use state::*;

declare_id!("2b8CqXPNDLxNeCgypJ3G2fbNgSua4VLGGkgtKjXCc2o5");

#[program]
pub mod nexum {
    use super::*;

    /// Create a new recurring task with an escrow deposit.
    pub fn create_task(
        ctx: Context<CreateTask>,
        user_seed: [u8; 32],
        task_type: TaskType,
        schedule: String,
        task_hash: [u8; 32],
        prover: Pubkey,
        base_fee: u64,
        included_tokens: u64,
        token_rate: u64,
        max_fee_per_execution: u64,
        max_executions: u64,
        initial_deposit: u64,
    ) -> Result<()> {
        instructions::create_task::create_task_handler(
            ctx,
            user_seed,
            task_type,
            schedule,
            task_hash,
            prover,
            base_fee,
            included_tokens,
            token_rate,
            max_fee_per_execution,
            max_executions,
            initial_deposit,
        )
    }

    /// Record a single execution cycle for an existing task.
    pub fn record_execution(
        ctx: Context<RecordExecution>,
        cycle: u64,
        result_hash: [u8; 32],
        result_cid: String,
        tokens_used: u64,
        api_response_hash: [u8; 32],
        api_response_cid: String,
    ) -> Result<()> {
        instructions::record_execution::record_execution_handler(
            ctx, cycle, result_hash, result_cid,
            tokens_used, api_response_hash, api_response_cid,
        )
    }

    /// Top-up the task escrow with additional funds.
    pub fn top_up(ctx: Context<TopUp>, amount: u64) -> Result<()> {
        instructions::top_up::top_up_handler(ctx, amount)
    }

    /// Transition a task to a new status (owner or prover).
    pub fn set_status(ctx: Context<SetStatus>, new_status: TaskStatus) -> Result<()> {
        instructions::set_status::set_status_handler(ctx, new_status)
    }

    /// Cancel a task and refund remaining escrow to the owner.
    pub fn cancel_and_refund(ctx: Context<CancelAndRefund>) -> Result<()> {
        instructions::cancel_and_refund::cancel_and_refund_handler(ctx)
    }
}
