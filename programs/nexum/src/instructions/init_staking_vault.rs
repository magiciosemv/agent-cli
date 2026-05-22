use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::state::StakingVault;

#[derive(Accounts)]
pub struct InitStakingVault<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = 8 + StakingVault::INIT_SPACE,
        seeds = [b"staking-vault-info"],
        bump,
    )]
    pub staking_vault_info: Account<'info, StakingVault>,

    #[account(
        init,
        payer = authority,
        token::mint = usdc_mint,
        token::authority = staking_vault_info,
        seeds = [b"staking-vault"],
        bump,
    )]
    pub staking_vault: Account<'info, TokenAccount>,

    pub usdc_mint: Account<'info, Mint>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
}

pub fn init_staking_vault_handler(ctx: Context<InitStakingVault>) -> Result<()> {
    let vault_info = &mut ctx.accounts.staking_vault_info;
    vault_info.authority = ctx.accounts.authority.key();
    vault_info.vault_token_account = ctx.accounts.staking_vault.key();
    vault_info.total_staked = 0;
    vault_info.bump = ctx.bumps.staking_vault_info;

    Ok(())
}
