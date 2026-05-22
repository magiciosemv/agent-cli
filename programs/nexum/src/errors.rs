use anchor_lang::prelude::*;

#[error_code]
pub enum NexumError {
    #[msg("Invalid status transition")]
    InvalidStatusTransition,
    #[msg("Insufficient funds")]
    InsufficientFunds,
    #[msg("Task is not active")]
    TaskNotActive,
    #[msg("Signer is not the task owner")]
    NotOwner,
    #[msg("Signer is not the assigned prover")]
    NotProver,
    #[msg("Task has no remaining executions")]
    TaskExhausted,
    #[msg("Task has been cancelled")]
    TaskCancelled,
    #[msg("Invalid max executions value")]
    InvalidMaxExecutions,
    #[msg("Invalid fee value")]
    InvalidFee,
    #[msg("Invalid deposit amount")]
    InvalidDeposit,
    #[msg("Schedule string is too long")]
    ScheduleTooLong,
    #[msg("Result CID is too long")]
    ResultCidTooLong,
    #[msg("User seed is too long")]
    UserSeedTooLong,
    #[msg("Cycle does not match executions_done")]
    InvalidCycle,
    #[msg("max_fee_per_execution must be >= base_fee")]
    MaxFeeBelowBaseFee,
    #[msg("api_response_cid is too long")]
    ApiResponseCidTooLong,
    #[msg("Escrow account does not match task state")]
    InvalidEscrow,
    #[msg("Task is in terminal state (cancelled or exhausted)")]
    TaskInTerminalState,
    #[msg("Prover is already registered")]
    ProverAlreadyRegistered,
    #[msg("Withdrawal amount exceeds available stake")]
    InsufficientStake,
    #[msg("Staking vault has already been initialized")]
    StakingVaultAlreadyInitialized,
    #[msg("Task is not in Bidding or ReBidding state")]
    TaskNotBidding,
    #[msg("Prover does not have enough available stake")]
    InsufficientAvailableStake,
    #[msg("Only the lease prover can execute this task")]
    NotLeaseProver,
    #[msg("Frozen amount exceeds available balance")]
    FrozenExceedsBalance,
    #[msg("Freeze window has not expired yet")]
    FreezeWindowNotExpired,
    #[msg("No frozen amount to release")]
    NoFrozenAmount,
    // Phase 3: Challenge + Slashing + Timeout + Abandon
    #[msg("Execution is outside the freeze window")]
    OutsideFreezeWindow,
    #[msg("Execution has already been challenged")]
    AlreadyChallenged,
    #[msg("Dispute has already been resolved")]
    DisputeAlreadyResolved,
    #[msg("Insufficient arbiter signatures")]
    InsufficientArbiterSignatures,
    #[msg("Invalid arbiter signature")]
    InvalidArbiterSignature,
    #[msg("Execution has not timed out")]
    NotTimedOut,
    #[msg("Consecutive user failures below abandon threshold")]
    AbandonThresholdNotMet,
    #[msg("Task has no active lease")]
    NoActiveLease,
    #[msg("Arbiter threshold must be between 2 and 3")]
    InvalidThreshold,
    #[msg("Lease has expired")]
    LeaseExpired,
    #[msg("Task is not cancelled")]
    TaskNotCancelled,
}
