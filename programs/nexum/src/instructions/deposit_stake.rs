use anchor_lang::prelude::*;
use anchor_spl::token::{transfer, Mint, Token, TokenAccount, Transfer};

use crate::errors::NexumError;
use crate::state::{ProverProfile, StakingVault};

#[derive(Accounts)]
pub struct DepositStake<'info> {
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
        constraint = wallet_token_account.owner == wallet.key(),
        constraint = wallet_token_account.mint == staking_vault.mint,
    )]
    pub wallet_token_account: Account<'info, TokenAccount>,

    pub usdc_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

pub fn deposit_stake_handler(ctx: Context<DepositStake>, amount: u64) -> Result<()> {
    require!(amount > 0, NexumError::InvalidDeposit);

    transfer(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.wallet_token_account.to_account_info(),
                to: ctx.accounts.staking_vault.to_account_info(),
                authority: ctx.accounts.wallet.to_account_info(),
            },
        ),
        amount,
    )?;

    ctx.accounts.prover_profile.stake_amount = ctx.accounts.prover_profile.stake_amount.saturating_add(amount);
    ctx.accounts.staking_vault_info.total_staked = ctx.accounts.staking_vault_info.total_staked.saturating_add(amount);

    Ok(())
}
