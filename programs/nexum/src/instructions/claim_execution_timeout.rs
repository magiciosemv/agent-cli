use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::NexumError;
use crate::reputation::{update_reputation, ReputationEvent};
use crate::state::{ProverProfile, ProverReputation, StakingVault, TaskState, TaskStatus};

/// 5-minute confirmation window (seconds).
const CONFIRM_WINDOW_SECONDS: i64 = 300;

#[derive(Accounts)]
pub struct ClaimExecutionTimeout<'info> {
    /// Owner or Watcher can call (permissionless).
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(
        mut,
        constraint = task_state.status == TaskStatus::Active @ NexumError::TaskNotActive,
    )]
    pub task_state: Box<Account<'info, TaskState>>,

    #[account(
        mut,
        constraint = escrow.key() == task_state.escrow @ NexumError::InvalidEscrow,
    )]
    pub escrow: Box<Account<'info, TokenAccount>>,

    /// Owner's token account to receive the timeout penalty.
    #[account(mut)]
    pub owner_token_account: Box<Account<'info, TokenAccount>>,

    /// Staking vault info PDA (authority of staking_vault token account).
    #[account(
        mut,
        seeds = [b"staking-vault-info"],
        bump = staking_vault_info.bump,
    )]
    pub staking_vault_info: Box<Account<'info, StakingVault>>,

    /// Staking vault token account (holds all prover stakes).
    #[account(
        mut,
        seeds = [b"staking-vault"],
        bump,
        constraint = staking_vault.key() == staking_vault_info.vault_token_account @ NexumError::InvalidEscrow,
    )]
    pub staking_vault: Box<Account<'info, TokenAccount>>,

    /// Prover profile to adjust locked stake.
    #[account(
        mut,
        constraint = prover_profile.wallet == task_state.lease_prover @ NexumError::NotProver,
    )]
    pub prover_profile: Box<Account<'info, ProverProfile>>,

    /// Prover reputation to update.
    #[account(
        mut,
        constraint = prover_reputation.prover == task_state.lease_prover @ NexumError::NotProver,
    )]
    pub prover_reputation: Box<Account<'info, ProverReputation>>,

    pub usdc_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

pub fn claim_execution_timeout_handler(
    ctx: Context<ClaimExecutionTimeout>,
) -> Result<()> {
    let task = &mut ctx.accounts.task_state;
    let now = Clock::get()?.unix_timestamp;

    if !task.prover_confirmed {
        // Phase 1: Prover has NOT confirmed yet
        // Check 5-minute confirmation window
        require!(
            now - task.assigned_at > CONFIRM_WINDOW_SECONDS,
            NexumError::NotTimedOut
        );

        // Unlock prover's stake using stored locked_stake
        let profile = &mut ctx.accounts.prover_profile;
        profile.locked_amount = profile.locked_amount.saturating_sub(task.locked_stake);

        // Window expired → ReBidding, NO penalty, NO reputation change
        task.status = TaskStatus::ReBidding;
        task.lease_prover = Pubkey::default();
        task.prover_confirmed = false;
        task.assigned_at = 0;
        task.locked_stake = 0;

        msg!(
            "Confirmation window expired. Task → ReBidding. Stake unlocked. No penalty."
        );

        return Ok(());
    }

    // Phase 2: Prover confirmed — normal timeout logic
    let timeout_threshold = task.timeout_threshold;
    require!(
        timeout_threshold > 0 && now - task.last_executed_at > timeout_threshold,
        NexumError::NotTimedOut
    );

    // Capture account_info before mutable borrows
    let escrow_info = ctx.accounts.escrow.to_account_info();
    let task_state_info = task.to_account_info();
    let vault_info = ctx.accounts.staking_vault_info.to_account_info();
    let vault_token_info = ctx.accounts.staking_vault.to_account_info();

    // Refund frozen funds to owner (prover timed out, doesn't deserve them)
    let frozen = task.frozen_amount;
    if frozen > 0 {
        let task_seeds = &[
            b"task".as_ref(),
            task.owner.as_ref(),
            task.user_seed.as_ref(),
            &[task.bump],
        ];
        let task_signer_seeds = &[&task_seeds[..]];

        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: escrow_info.clone(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.owner_token_account.to_account_info(),
                    authority: task_state_info.clone(),
                },
                task_signer_seeds,
            ),
            frozen,
            ctx.accounts.usdc_mint.decimals,
        )?;
        task.frozen_amount = 0;
    }

    // Timeout penalty: max_fee_per_execution × 3
    let penalty = task
        .max_fee_per_execution
        .checked_mul(3)
        .ok_or(NexumError::InsufficientFunds)?;

    // Cap penalty at prover's available (unlocked) stake
    let profile = &ctx.accounts.prover_profile;
    let available_stake = profile.stake_amount.saturating_sub(profile.locked_amount);
    let actual_penalty = std::cmp::min(penalty, available_stake);

    // Transfer penalty from staking vault → owner
    if actual_penalty > 0 {
        let vault_bump = ctx.accounts.staking_vault_info.bump;
        let vault_signer_seeds: &[&[u8]] = &[b"staking-vault-info", &[vault_bump]];
        let vault_signer = &[vault_signer_seeds];

        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: vault_token_info.clone(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.owner_token_account.to_account_info(),
                    authority: vault_info.clone(),
                },
                vault_signer,
            ),
            actual_penalty,
            ctx.accounts.usdc_mint.decimals,
        )?;

        // Deduct from prover's stake and vault total
        let vault_account = &mut ctx.accounts.staking_vault_info;
        vault_account.total_staked = vault_account.total_staked.saturating_sub(actual_penalty);
    }

    // Unlock prover's stake using stored locked_stake
    let profile = &mut ctx.accounts.prover_profile;
    profile.locked_amount = profile.locked_amount.saturating_sub(task.locked_stake);
    profile.stake_amount = profile.stake_amount.saturating_sub(actual_penalty);

    // Update reputation: Timeout
    let reputation = &mut ctx.accounts.prover_reputation;
    update_reputation(reputation, ReputationEvent::Timeout);

    // Task → ReBidding, reset state
    task.status = TaskStatus::ReBidding;
    task.lease_prover = Pubkey::default();
    task.consecutive_user_failures = 0;
    task.prover_confirmed = false;
    task.assigned_at = 0;
    task.locked_stake = 0;

    msg!(
        "Timeout claimed. Penalty: {} from prover stake → owner. Task → ReBidding.",
        actual_penalty
    );

    Ok(())
}
