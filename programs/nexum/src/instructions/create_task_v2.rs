use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::NexumError;
use crate::state::{TaskState, TaskStatus, TaskType};
use crate::utils::parse_cron_interval_seconds;

#[derive(Accounts)]
#[instruction(user_seed: [u8; 32])]
pub struct CreateTaskV2<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        init,
        payer = owner,
        space = 8 + TaskState::INIT_SPACE,
        seeds = [b"task", owner.key().as_ref(), user_seed.as_ref()],
        bump,
    )]
    pub task_state: Account<'info, TaskState>,

    #[account(
        init,
        payer = owner,
        associated_token::mint = usdc_mint,
        associated_token::authority = task_state,
    )]
    pub escrow: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = owner_token_account.owner == owner.key(),
        constraint = owner_token_account.mint == usdc_mint.key(),
    )]
    pub owner_token_account: Account<'info, TokenAccount>,

    pub usdc_mint: Account<'info, Mint>,
    pub rent: Sysvar<'info, Rent>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

#[allow(clippy::too_many_arguments)]
pub fn create_task_v2_handler(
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
    require!(base_fee > 0, NexumError::InvalidFee);
    require!(max_fee_per_execution >= base_fee, NexumError::MaxFeeBelowBaseFee);
    require!(schedule.len() <= 64, NexumError::ScheduleTooLong);
    // If max_executions is set, lease_cycles must not exceed it
    if max_executions > 0 {
        require!(lease_cycles <= max_executions, NexumError::InvalidFee);
    }

    let seed_str = std::str::from_utf8(&user_seed)
        .map_err(|_| error!(NexumError::UserSeedTooLong))?;
    let trimmed = seed_str.trim_end_matches('\0');
    require!(trimmed.len() <= 32, NexumError::UserSeedTooLong);

    let task_state = &mut ctx.accounts.task_state;

    task_state.owner = ctx.accounts.owner.key();
    task_state.prover = Pubkey::default();
    task_state.user_seed = user_seed;
    task_state.task_type = task_type;
    task_state.schedule = schedule;
    task_state.escrow = ctx.accounts.escrow.key();
    task_state.base_fee = base_fee;
    task_state.included_tokens = included_tokens;
    task_state.token_rate = token_rate;
    task_state.max_fee_per_execution = max_fee_per_execution;
    task_state.max_executions = max_executions;
    task_state.executions_done = 0;
    task_state.task_hash = task_hash;
    task_state.created_at = Clock::get()?.unix_timestamp;
    task_state.bump = ctx.bumps.task_state;

    // V2 fields
    task_state.frozen_amount = 0;
    task_state.lease_prover = Pubkey::default();
    task_state.lease_expiry = 0;
    task_state.last_executed_at = 0;
    task_state.consecutive_user_failures = 0;
    task_state.min_stake_multiplier = 150; // 1.5x
    let interval = parse_cron_interval_seconds(&task_state.schedule);
    task_state.timeout_threshold = interval * 3;

    // Always enter Bidding state (no direct prover assignment)
    task_state.status = TaskStatus::Bidding;

    // V2 bidding fields
    task_state.lease_cycles = lease_cycles;
    task_state.prover_confirmed = false;
    task_state.assigned_at = 0;
    task_state.locked_stake = 0;

    // Initial deposit
    if initial_deposit > 0 {
        transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.owner_token_account.to_account_info(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.escrow.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            initial_deposit,
            ctx.accounts.usdc_mint.decimals,
        )?;
    }

    Ok(())
}
