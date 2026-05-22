use anchor_lang::prelude::*;

use crate::state::ArbiterConfig;

#[derive(Accounts)]
pub struct InitArbiterConfig<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = 8 + ArbiterConfig::INIT_SPACE,
        seeds = [b"arbiter-config"],
        bump,
    )]
    pub arbiter_config: Account<'info, ArbiterConfig>,

    pub system_program: Program<'info, System>,
}

pub fn init_arbiter_config_handler(
    ctx: Context<InitArbiterConfig>,
    arbiter0: Pubkey,
    arbiter1: Pubkey,
    arbiter2: Pubkey,
    threshold: u8,
) -> Result<()> {
    require!(threshold >= 2 && threshold <= 3, crate::errors::NexumError::InvalidThreshold);

    let config = &mut ctx.accounts.arbiter_config;
    config.arbiters = [arbiter0, arbiter1, arbiter2];
    config.threshold = threshold;
    config.bump = ctx.bumps.arbiter_config;

    msg!("Arbiter config initialized: threshold={}", threshold);
    Ok(())
}
