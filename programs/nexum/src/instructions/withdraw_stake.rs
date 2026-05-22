use anchor_lang::prelude::*;
use anchor_spl::token::{transfer, Token, TokenAccount, Transfer};

use crate::errors::NexumError;
use crate::state::{ProverProfile, StakingVault};

#[derive(Accounts)]
pub struct WithdrawStake<'info> {
    #[account(mut)]
    pub wallet: Signer<'info>,

    #[account(
        mut,
        seeds = [b"prover", wallet.key().as_ref()],
        bump,
        constraint = prover_profile.is_active @ NexumError::TaskNotActive,
    )]
    pub prover_profile: Account<'info, ProverProfile>,

    #[account(
        mut,
        seeds = [b"staking-vault-info"],
        bump = staking_vault_info.bump,
    )]
    pub staking_vault_info: Account<'info, StakingVault>,

    #[account(
        mut,
        seeds = [b"staking-vault"],
        bump,
    )]
    pub staking_vault: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = wallet_token_account.owner == wallet.key() @ NexumError::NotOwner,
        constraint = wallet_token_account.mint == staking_vault.mint @ NexumError::InvalidEscrow,
    )]
    pub wallet_token_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

pub fn withdraw_stake_handler(ctx: Context<WithdrawStake>, amount: u64) -> Result<()> {
    require!(amount > 0, NexumError::InvalidDeposit);

    let profile = &ctx.accounts.prover_profile;
    let available = profile.stake_amount.saturating_sub(profile.locked_amount);
    require!(amount <= available, NexumError::InsufficientStake);

    // Sign with staking-vault-info PDA seeds (the authority of the staking vault token account)
    let bump = ctx.accounts.staking_vault_info.bump;
    let signer_seeds: &[&[u8]] = &[b"staking-vault-info", &[bump]];

    transfer(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.staking_vault.to_account_info(),
                to: ctx.accounts.wallet_token_account.to_account_info(),
                authority: ctx.accounts.staking_vault_info.to_account_info(),
            },
            &[signer_seeds],
        ),
        amount,
    )?;

    let profile = &mut ctx.accounts.prover_profile;
    profile.stake_amount = profile.stake_amount.saturating_sub(amount);
    ctx.accounts.staking_vault_info.total_staked = ctx.accounts.staking_vault_info.total_staked.saturating_sub(amount);

    Ok(())
}
