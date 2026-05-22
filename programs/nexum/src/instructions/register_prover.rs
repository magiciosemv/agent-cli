use anchor_lang::prelude::*;

use crate::state::{ProverProfile, ProverReputation};

#[derive(Accounts)]
pub struct RegisterProver<'info> {
    #[account(mut)]
    pub wallet: Signer<'info>,

    #[account(
        init,
        payer = wallet,
        space = 8 + ProverProfile::INIT_SPACE,
        seeds = [b"prover", wallet.key().as_ref()],
        bump,
    )]
    pub prover_profile: Account<'info, ProverProfile>,

    #[account(
        init,
        payer = wallet,
        space = 8 + ProverReputation::INIT_SPACE,
        seeds = [b"reputation", wallet.key().as_ref()],
        bump,
    )]
    pub prover_reputation: Account<'info, ProverReputation>,

    pub system_program: Program<'info, System>,
}

pub fn register_prover_handler(ctx: Context<RegisterProver>) -> Result<()> {
    let profile = &mut ctx.accounts.prover_profile;
    profile.wallet = ctx.accounts.wallet.key();
    profile.stake_amount = 0;
    profile.locked_amount = 0;
    profile.registered_at = Clock::get()?.unix_timestamp;
    profile.is_active = true;
    profile.bump = ctx.bumps.prover_profile;

    let reputation = &mut ctx.accounts.prover_reputation;
    reputation.prover = ctx.accounts.wallet.key();
    reputation.score = 100;
    reputation.total_executions = 0;
    reputation.successful_executions = 0;
    reputation.challenge_count = 0;
    reputation.challenge_lost = 0;
    reputation.timeout_count = 0;
    reputation.abandon_count = 0;
    reputation.last_updated_at = Clock::get()?.unix_timestamp;

    Ok(())
}
