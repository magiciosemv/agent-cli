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
