use anchor_lang::prelude::*;

pub mod errors;
pub mod instructions;
pub mod reputation;
pub mod state;
pub mod utils;

use instructions::*;
use state::*;

declare_id!("GkjTQ6huSrT92RyDxGpQmB5Y4HrfEfEBE6wanhJZJpBX");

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

    // ── V2: Prover Registration & Staking ──

    /// Initialize the global Staking Vault (one-time).
    pub fn init_staking_vault(ctx: Context<InitStakingVault>) -> Result<()> {
        instructions::init_staking_vault::init_staking_vault_handler(ctx)
    }

    /// Register a new Prover with profile and reputation PDAs.
    pub fn register_prover(ctx: Context<RegisterProver>) -> Result<()> {
        instructions::register_prover::register_prover_handler(ctx)
    }

    /// Deposit USDC into the Staking Vault.
    pub fn deposit_stake(ctx: Context<DepositStake>, amount: u64) -> Result<()> {
        instructions::deposit_stake::deposit_stake_handler(ctx, amount)
    }

    /// Withdraw unlocked USDC from the Staking Vault.
    pub fn withdraw_stake(ctx: Context<WithdrawStake>, amount: u64) -> Result<()> {
        instructions::withdraw_stake::withdraw_stake_handler(ctx, amount)
    }

    // ── V2: Bidding, Lease, Execution, Challenge ──

    /// Place a bid on a task in Bidding/ReBidding state.
    pub fn place_bid(ctx: Context<PlaceBid>) -> Result<()> {
        instructions::place_bid::place_bid_handler(ctx)
    }

    /// Confirm task assignment (prover acknowledges the task).
    pub fn confirm_task(ctx: Context<ConfirmTask>) -> Result<()> {
        instructions::confirm_task::confirm_task_handler(ctx)
    }

    /// Update task parameters (owner only, Bidding/ReBidding only).
    pub fn update_task(
        ctx: Context<UpdateTask>,
        lease_cycles: Option<u64>,
    ) -> Result<()> {
        instructions::update_task::update_task_handler(ctx, lease_cycles)
    }

    /// Create a V2 task with Bidding mode support.
    pub fn create_task_v2(
        ctx: Context<CreateTaskV2>,
        user_seed: [u8; 32],
        task_type: TaskType,
        schedule: String,
        task_hash: [u8; 32],
        base_fee: u64,
        included_tokens: u64,
        token_rate: u64,
        max_fee_per_execution: u64,
        max_executions: u64,
        initial_deposit: u64,
        lease_cycles: u64,
    ) -> Result<()> {
        instructions::create_task_v2::create_task_v2_handler(
            ctx, user_seed, task_type, schedule, task_hash,
            base_fee, included_tokens, token_rate, max_fee_per_execution,
            max_executions, initial_deposit, lease_cycles,
        )
    }

    /// Assign a task lease to a winning Prover (Bidding → Active).
    pub fn assign_task_lease(
        ctx: Context<AssignTaskLease>,
        prover: Pubkey,
    ) -> Result<()> {
        instructions::assign_task_lease::assign_task_lease_handler(ctx, prover)
    }

    /// Record execution V2 with exclusive prover check and frozen marking.
    pub fn record_execution_v2(
        ctx: Context<RecordExecutionV2>,
        cycle: u64,
        result_hash: [u8; 32],
        result_cid: String,
        tokens_used: u64,
        api_response_hash: [u8; 32],
        api_response_cid: String,
    ) -> Result<()> {
        instructions::record_execution_v2::record_execution_v2_handler(
            ctx, cycle, result_hash, result_cid,
            tokens_used, api_response_hash, api_response_cid,
        )
    }

    /// Record a user-caused failure (increments consecutive_user_failures).
    pub fn record_user_failure(ctx: Context<RecordUserFailure>) -> Result<()> {
        instructions::record_user_failure::record_user_failure_handler(ctx)
    }

    /// Release frozen funds after freeze window expires.
    pub fn release_frozen(ctx: Context<ReleaseFrozen>) -> Result<()> {
        instructions::release_frozen::release_frozen_handler(ctx)
    }

    /// Release frozen funds from a cancelled task back to owner.
    pub fn release_frozen_cancelled(ctx: Context<ReleaseFrozenCancelled>) -> Result<()> {
        instructions::release_frozen_cancelled::release_frozen_cancelled_handler(ctx)
    }

    /// Cancel a V2 task and refund escrow (minus frozen) to owner.
    pub fn cancel_task_v2(ctx: Context<CancelTaskV2>) -> Result<()> {
        instructions::cancel_task_v2::cancel_task_v2_handler(ctx)
    }

    // ── V2 Phase 3: Challenge, Arbitration, Timeout, Abandon ──

    /// Initialize the arbiter configuration (one-time).
    pub fn init_arbiter_config(
        ctx: Context<InitArbiterConfig>,
        arbiter0: Pubkey,
        arbiter1: Pubkey,
        arbiter2: Pubkey,
        threshold: u8,
    ) -> Result<()> {
        instructions::init_arbiter_config::init_arbiter_config_handler(
            ctx, arbiter0, arbiter1, arbiter2, threshold,
        )
    }

    /// Challenge an execution within the freeze window.
    pub fn challenge_execution(
        ctx: Context<ChallengeExecution>,
        cycle: u64,
        evidence_hash: [u8; 32],
    ) -> Result<()> {
        instructions::challenge_execution::challenge_execution_handler(
            ctx, cycle, evidence_hash,
        )
    }

    /// Resolve a dispute (arbiter only).
    pub fn resolve_dispute(
        ctx: Context<ResolveDispute>,
        prover_guilty: bool,
    ) -> Result<()> {
        instructions::resolve_dispute::resolve_dispute_handler(ctx, prover_guilty)
    }

    /// Claim execution timeout (permissionless).
    pub fn claim_execution_timeout(ctx: Context<ClaimExecutionTimeout>) -> Result<()> {
        instructions::claim_execution_timeout::claim_execution_timeout_handler(ctx)
    }

    /// Prover abandons task after consecutive user failures.
    pub fn abandon_task(ctx: Context<AbandonTask>) -> Result<()> {
        instructions::abandon_task::abandon_task_handler(ctx)
    }

    /// Permissionless: transition task to ReBidding when lease expires.
    pub fn claim_lease_expiry(ctx: Context<ClaimLeaseExpiry>) -> Result<()> {
        instructions::claim_lease_expiry::claim_lease_expiry_handler(ctx)
    }
}
