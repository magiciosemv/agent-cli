use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::NexumError;
use crate::reputation::{update_reputation, ReputationEvent};
use crate::state::{ArbiterConfig, Dispute, ProverProfile, ProverReputation, StakingVault, TaskState, TaskStatus};

#[derive(Accounts)]
pub struct ResolveDispute<'info> {
    /// Primary arbiter (must be in ArbiterConfig). Additional arbiters passed
    /// via remaining_accounts. Total unique signers must >= threshold (2/3).
    #[account(mut)]
    pub arbiter: Signer<'info>,

    #[account(
        seeds = [b"arbiter-config"],
        bump = arbiter_config.bump,
    )]
    pub arbiter_config: Box<Account<'info, ArbiterConfig>>,

    #[account(
        mut,
        constraint = !dispute.resolved @ NexumError::DisputeAlreadyResolved,
    )]
    pub dispute: Box<Account<'info, Dispute>>,

    #[account(
        mut,
        constraint = task_state.key() == dispute.task_state @ NexumError::InvalidEscrow,
    )]
    pub task_state: Box<Account<'info, TaskState>>,

    #[account(
        mut,
        constraint = escrow.key() == task_state.escrow @ NexumError::InvalidEscrow,
    )]
    pub escrow: Box<Account<'info, TokenAccount>>,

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

    /// Prover profile to unlock/adjust stake.
    #[account(
        mut,
        constraint = prover_profile.wallet == dispute.prover @ NexumError::NotProver,
    )]
    pub prover_profile: Box<Account<'info, ProverProfile>>,

    /// Prover reputation to update.
    #[account(
        mut,
        constraint = prover_reputation.prover == dispute.prover @ NexumError::NotProver,
    )]
    pub prover_reputation: Box<Account<'info, ProverReputation>>,

    /// Challenger's token account (receives bounty if prover guilty).
    #[account(
        mut,
        constraint = challenger_token_account.mint == usdc_mint.key() @ NexumError::InvalidEscrow,
    )]
    pub challenger_token_account: Box<Account<'info, TokenAccount>>,

    /// Owner's token account (receives compensation if prover guilty).
    #[account(
        mut,
        constraint = owner_token_account.owner == task_state.owner @ NexumError::NotOwner,
        constraint = owner_token_account.mint == usdc_mint.key() @ NexumError::InvalidEscrow,
    )]
    pub owner_token_account: Box<Account<'info, TokenAccount>>,

    /// Prover's token account (receives bond if prover innocent).
    #[account(
        mut,
        constraint = prover_token_account.owner == dispute.prover @ NexumError::NotProver,
        constraint = prover_token_account.mint == usdc_mint.key() @ NexumError::InvalidEscrow,
    )]
    pub prover_token_account: Box<Account<'info, TokenAccount>>,

    pub usdc_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

pub fn resolve_dispute_handler(ctx: Context<ResolveDispute>, prover_guilty: bool) -> Result<()> {
    // Verify 2/3 multisig: collect all arbiter signers (primary + remaining_accounts)
    let config = &ctx.accounts.arbiter_config;
    let mut signer_keys: Vec<Pubkey> = Vec::new();

    // Primary arbiter (declared account, always a signer)
    let primary = ctx.accounts.arbiter.key();
    require!(
        config.arbiters.contains(&primary),
        NexumError::InvalidArbiterSignature
    );
    signer_keys.push(primary);

    // Additional arbiters passed via remaining_accounts
    for acc in ctx.remaining_accounts.iter() {
        require!(acc.is_signer, NexumError::InvalidArbiterSignature);
        let key = acc.key();
        require!(
            config.arbiters.contains(&key),
            NexumError::InvalidArbiterSignature
        );
        if !signer_keys.contains(&key) {
            signer_keys.push(key);
        }
    }

    // Enforce threshold: must have >= threshold unique arbiters
    require!(
        signer_keys.len() >= config.threshold as usize,
        NexumError::InsufficientArbiterSignatures
    );

    let dispute = &ctx.accounts.dispute;

    // Capture account_info and compute seeds BEFORE taking &mut borrow
    let escrow_info = ctx.accounts.escrow.to_account_info();
    let task_state_info = ctx.accounts.task_state.to_account_info();
    let vault_info = ctx.accounts.staking_vault_info.to_account_info();
    let vault_token_info = ctx.accounts.staking_vault.to_account_info();

    let frozen;
    let per_task_stake;
    let bond = dispute.dispute_bond;

    // Task PDA signer seeds — read from account reference without &mut
    {
        let task_ref = &ctx.accounts.task_state;
        let remaining_cycles = if task_ref.max_executions == 0 {
            100u64
        } else {
            task_ref.max_executions.saturating_sub(task_ref.executions_done)
        };
        let multiplier = task_ref.min_stake_multiplier as u64;
        per_task_stake = task_ref
            .max_fee_per_execution
            .checked_mul(multiplier)
            .ok_or(NexumError::InsufficientFunds)?
            .checked_mul(remaining_cycles)
            .ok_or(NexumError::InsufficientFunds)?
            .checked_div(100)
            .ok_or(NexumError::InsufficientFunds)?;
        frozen = task_ref.frozen_amount;
    }

    // Build signer seeds from captured values (avoids borrowing task_state)
    let owner_key = ctx.accounts.task_state.owner;
    let user_seed = ctx.accounts.task_state.user_seed;
    let task_bump = ctx.accounts.task_state.bump;
    let task_seeds: &[&[u8]] = &[
        b"task".as_ref(),
        owner_key.as_ref(),
        user_seed.as_ref(),
        &[task_bump],
    ];
    let task_signer_seeds = &[task_seeds];

    // Staking vault PDA signer seeds
    let vault_bump = ctx.accounts.staking_vault_info.bump;
    let vault_signer_seeds: &[&[u8]] = &[b"staking-vault-info", &[vault_bump]];
    let vault_signer = &[vault_signer_seeds];

    // Now take mutable borrows
    let task = &mut ctx.accounts.task_state;
    let profile = &mut ctx.accounts.prover_profile;
    let reputation = &mut ctx.accounts.prover_reputation;
    let vault_info_account = &mut ctx.accounts.staking_vault_info;

    if prover_guilty {
        // === Prover guilty: Slash per_task_stake + refund frozen to owner ===

        // 1. Refund frozen_amount to owner from escrow
        if frozen > 0 {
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

        // 2. Slash per_task_stake from Staking Vault → escrow
        if per_task_stake > 0 {
            transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    TransferChecked {
                        from: vault_token_info.clone(),
                        mint: ctx.accounts.usdc_mint.to_account_info(),
                        to: escrow_info.clone(),
                        authority: vault_info.clone(),
                    },
                    vault_signer,
                ),
                per_task_stake,
                ctx.accounts.usdc_mint.decimals,
            )?;
            vault_info_account.total_staked = vault_info_account.total_staked.saturating_sub(per_task_stake);
            profile.stake_amount = profile.stake_amount.saturating_sub(per_task_stake);
        }

        // 3. Distribute slashed amount: 75% challenger, 25% owner
        let challenger_share = per_task_stake.checked_mul(75).ok_or(NexumError::InsufficientFunds)? / 100;
        let owner_share = per_task_stake.saturating_sub(challenger_share);

        if challenger_share > 0 {
            transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    TransferChecked {
                        from: escrow_info.clone(),
                        mint: ctx.accounts.usdc_mint.to_account_info(),
                        to: ctx.accounts.challenger_token_account.to_account_info(),
                        authority: task_state_info.clone(),
                    },
                    task_signer_seeds,
                ),
                challenger_share,
                ctx.accounts.usdc_mint.decimals,
            )?;
        }

        if owner_share > 0 {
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
                owner_share,
                ctx.accounts.usdc_mint.decimals,
            )?;
        }

        // 4. Return dispute_bond to challenger (they were correct)
        if bond > 0 {
            transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    TransferChecked {
                        from: escrow_info.clone(),
                        mint: ctx.accounts.usdc_mint.to_account_info(),
                        to: ctx.accounts.challenger_token_account.to_account_info(),
                        authority: task_state_info.clone(),
                    },
                    task_signer_seeds,
                ),
                bond,
                ctx.accounts.usdc_mint.decimals,
            )?;
        }

        // 5. Unlock prover's stake for this task
        profile.locked_amount = profile.locked_amount.saturating_sub(per_task_stake);

        // 6. Update reputation: ChallengeLost (-25)
        update_reputation(reputation, ReputationEvent::ChallengeLost);

        // 7. Task → ReBidding
        task.status = TaskStatus::ReBidding;
        task.lease_prover = Pubkey::default();

        msg!(
            "Dispute resolved: PROVER GUILTY. Slashed {} from vault, challenger: {}, owner: {}, bond returned: {}",
            per_task_stake,
            challenger_share,
            owner_share,
            bond
        );
    } else {
        // === Prover innocent: bond goes to prover, frozen released to prover ===

        // 1. Transfer dispute bond from escrow to prover
        if bond > 0 {
            transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    TransferChecked {
                        from: escrow_info.clone(),
                        mint: ctx.accounts.usdc_mint.to_account_info(),
                        to: ctx.accounts.prover_token_account.to_account_info(),
                        authority: task_state_info.clone(),
                    },
                    task_signer_seeds,
                ),
                bond,
                ctx.accounts.usdc_mint.decimals,
            )?;
        }

        // 2. Release frozen funds to prover
        if frozen > 0 {
            transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    TransferChecked {
                        from: escrow_info.clone(),
                        mint: ctx.accounts.usdc_mint.to_account_info(),
                        to: ctx.accounts.prover_token_account.to_account_info(),
                        authority: task_state_info.clone(),
                    },
                    task_signer_seeds,
                ),
                frozen,
                ctx.accounts.usdc_mint.decimals,
            )?;
            task.frozen_amount = 0;
        }

        // 3. Update reputation: ChallengeWon (prover was innocent, no score change per PRD §6.2)
        update_reputation(reputation, ReputationEvent::ChallengeWon);

        msg!(
            "Dispute resolved: PROVER INNOCENT. Bond {} + frozen {} → prover",
            bond,
            frozen
        );
    }

    // Mark dispute as resolved
    let dispute = &mut ctx.accounts.dispute;
    dispute.resolved = true;

    Ok(())
}
