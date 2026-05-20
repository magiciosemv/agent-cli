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
}
