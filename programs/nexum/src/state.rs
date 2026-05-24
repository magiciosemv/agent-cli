use anchor_lang::prelude::*;

/// Types of tasks supported by the protocol.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum TaskType {
    LlmAnalysis,
    HttpFetch,
}

/// Lifecycle status of a task.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum TaskStatus {
    Active,
    Paused,
    Cancelled,  // terminal
    Exhausted,  // terminal
    Bidding,    // V2: waiting for Prover bids
    ReBidding,  // V2: Prover timed out, re-entering market
    LeaseExpired, // V2: lease expired, auto back to Bidding
}

/// Core task state stored on-chain as a PDA.
#[account]
#[derive(InitSpace)]
pub struct TaskState {
    /// Task owner / creator.
    pub owner: Pubkey,
    /// Prover that executes this task (defaults to owner at creation).
    pub prover: Pubkey,
    /// User-supplied seed (UTF-8 encoded, padded to 32 bytes with zeroes).
    pub user_seed: [u8; 32],
    /// Task type discriminator.
    pub task_type: TaskType,
    /// Cron-like schedule string (max 64 bytes).
    #[max_len(64)]
    pub schedule: String,
    /// Token escrow PDA that holds execution fees.
    pub escrow: Pubkey,
    /// Base fee per execution (USDC base units). Covers `included_tokens`.
    pub base_fee: u64,
    /// Tokens covered by base_fee (free tier).
    pub included_tokens: u64,
    /// Cost per token beyond included_tokens (USDC base units per token).
    pub token_rate: u64,
    /// Maximum fee the user accepts per execution (ceiling).
    pub max_fee_per_execution: u64,
    /// Maximum number of executions allowed (0 = unlimited).
    pub max_executions: u64,
    /// Counter of completed executions.
    pub executions_done: u64,
    /// Current lifecycle status.
    pub status: TaskStatus,
    /// SHA-256 hash of the extended config JSON.
    pub task_hash: [u8; 32],
    /// Unix timestamp when the task was created.
    pub created_at: i64,
    /// PDA bump seed.
    pub bump: u8,
    // ── V2 fields ──
    /// Amount currently frozen (pending settlement).
    pub frozen_amount: u64,
    /// The Prover that holds the lease (Pubkey::default() = none).
    pub lease_prover: Pubkey,
    /// Lease expiry cycle (executions_done at expiry).
    pub lease_expiry: u64,
    /// Unix timestamp of last execution.
    pub last_executed_at: i64,
    /// Consecutive user-caused failures (InsufficientFunds / EstimatedCostExceedsMax).
    pub consecutive_user_failures: u8,
    /// Stake multiplier in basis points (150 = 1.5x).
    pub min_stake_multiplier: u8,
    /// Timeout threshold in seconds (computed from schedule: interval × 3).
    pub timeout_threshold: i64,
    // ── V2 bidding fields ──
    /// Lease cycles for this task (set at create, used at assign).
    pub lease_cycles: u64,
    /// Whether the assigned prover has confirmed the task.
    pub prover_confirmed: bool,
    /// Unix timestamp when the task was assigned to a prover.
    pub assigned_at: i64,
    /// Amount of prover stake locked for this task (set at assign, cleared at unlock).
    pub locked_stake: u64,
}

/// Record of a single task execution, stored on-chain as a PDA.
#[account]
#[derive(InitSpace)]
pub struct ExecutionRecord {
    /// Reference to the parent TaskState PDA.
    pub task: Pubkey,
    /// Execution cycle number (monotonically increasing).
    pub cycle: u64,
    /// Unix timestamp of execution.
    pub executed_at: i64,
    /// SHA-256 hash of the execution result.
    pub result_hash: [u8; 32],
    /// IPFS CID of the full result payload (max 128 bytes).
    #[max_len(128)]
    pub result_cid: String,
    /// Prover that executed this cycle.
    pub prover: Pubkey,
    /// Fee actually paid for this execution (USDC base units).
    pub fee_paid: u64,
    /// Total tokens consumed (input + output).
    pub tokens_used: u64,
    /// SHA-256 hash of the raw LLM API response JSON (fingerprint for auditing).
    pub api_response_hash: [u8; 32],
    /// Storage address (local path or IPFS CID) of the full API response JSON.
    #[max_len(128)]
    pub api_response_cid: String,
    /// PDA bump seed.
    pub bump: u8,
}

/// On-chain info for the global Staking Vault (V2).
#[account]
#[derive(InitSpace)]
pub struct StakingVault {
    /// Authority that initialized the vault.
    pub authority: Pubkey,
    /// The SPL Token Account holding all Prover stakes.
    pub vault_token_account: Pubkey,
    /// Total amount currently staked across all Provers.
    pub total_staked: u64,
    /// PDA bump seed.
    pub bump: u8,
}

/// On-chain profile for a registered Prover (V2).
#[account]
#[derive(InitSpace)]
pub struct ProverProfile {
    /// The Prover's wallet address.
    pub wallet: Pubkey,
    /// Total amount staked in the Staking Vault (micro-USDC).
    pub stake_amount: u64,
    /// Amount currently locked by active task leases.
    pub locked_amount: u64,
    /// Unix timestamp of registration.
    pub registered_at: i64,
    /// Whether the Prover is currently active.
    pub is_active: bool,
    /// PDA bump seed.
    pub bump: u8,
}

/// On-chain reputation data for a Prover (V2).
#[account]
#[derive(InitSpace)]
pub struct ProverReputation {
    /// The Prover's wallet address.
    pub prover: Pubkey,
    /// Current reputation score (starts at 100).
    pub score: i64,
    /// Total number of executions.
    pub total_executions: u64,
    /// Number of successful executions.
    pub successful_executions: u64,
    /// Number of times challenged.
    pub challenge_count: u64,
    /// Number of challenges lost (Prover found guilty).
    pub challenge_lost: u64,
    /// Number of timeouts.
    pub timeout_count: u64,
    /// Number of task abandons (user-caused).
    pub abandon_count: u64,
    /// Unix timestamp of last update.
    pub last_updated_at: i64,
}

/// Record of a dispute against an execution (V2 Phase 3).
#[account]
#[derive(InitSpace)]
pub struct Dispute {
    /// The execution record being challenged.
    pub execution_record: Pubkey,
    /// The challenger who filed the dispute.
    pub challenger: Pubkey,
    /// The Prover being challenged.
    pub prover: Pubkey,
    /// The task state this dispute belongs to.
    pub task_state: Pubkey,
    /// The execution cycle being disputed.
    pub cycle: u64,
    /// Amount of dispute bond staked (micro-USDC).
    pub dispute_bond: u64,
    /// SHA-256 hash of the evidence.
    pub evidence_hash: [u8; 32],
    /// Whether this dispute has been resolved.
    pub resolved: bool,
    /// Unix timestamp of dispute creation.
    pub created_at: i64,
    /// PDA bump seed.
    pub bump: u8,
}

/// Configuration for the arbitration committee (V2 Phase 3).
#[account]
#[derive(InitSpace)]
pub struct ArbiterConfig {
    /// The 3 arbiter wallet addresses.
    pub arbiters: [Pubkey; 3],
    /// Signature threshold (2 = 2-of-3 multisig).
    pub threshold: u8,
    /// PDA bump seed.
    pub bump: u8,
}

/// On-chain bid from a Prover for a task in Bidding/ReBidding state.
#[account]
#[derive(InitSpace)]
pub struct Bid {
    /// The task being bid on.
    pub task_state: Pubkey,
    /// The Prover placing the bid.
    pub prover: Pubkey,
    /// Unix timestamp when the bid was placed.
    pub created_at: i64,
}
