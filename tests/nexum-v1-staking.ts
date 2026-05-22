// Inject proxy for Node.js fetch (undici) before any network calls
if (process.env.HTTPS_PROXY || process.env.HTTP_PROXY) {
  const { ProxyAgent, setGlobalDispatcher } = require("undici");
  const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  setGlobalDispatcher(new ProxyAgent(proxyUrl));
}

import * as anchor from "@anchor-lang/core";
import { Program, BN } from "@anchor-lang/core";
import { Nexum } from "../target/types/nexum";
import {
  createMint,
  createAccount,
  mintTo,
  getAccount,
} from "@solana/spl-token";
import { expect } from "chai";
import { Keypair, SystemProgram, PublicKey } from "@solana/web3.js";

describe("nexum-v2 (staking)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.nexum as Program<Nexum>;
  const authority = provider.wallet;

  let usdcMint: PublicKey;
  let authorityTokenAccount: PublicKey;

  // Prover keypair used across tests
  let proverKeypair: Keypair;
  let proverTokenAccount: PublicKey;

  // PDA addresses
  let stakingVaultInfoPda: PublicKey;
  let stakingVaultPda: PublicKey;
  let proverProfilePda: PublicKey;
  let proverReputationPda: PublicKey;

  const DEPOSIT_AMOUNT = new BN(5_000_000); // 5 USDC

  // ---------- Setup ----------

  before(async () => {
    // Derive PDA addresses first
    [stakingVaultInfoPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("staking-vault-info")],
      program.programId
    );

    [stakingVaultPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("staking-vault")],
      program.programId
    );

    // --- Initialize staking vault (idempotent) ---
    // Create a fresh USDC mint for this test suite
    usdcMint = await createMint(
      provider.connection,
      (authority as any).payer,
      authority.publicKey,
      authority.publicKey,
      6
    );

    try {
      await program.methods
        .initStakingVault()
        .accounts({
          authority: authority.publicKey,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .rpc();
    } catch (e: any) {
      if (e.message?.includes("already in use")) {
        // Vault already exists from another test suite — use its mint
        const vaultInfo = await program.account.stakingVault.fetch(
          stakingVaultInfoPda
        );
        const vaultAcct = await getAccount(
          provider.connection,
          vaultInfo.vaultTokenAccount
        );
        usdcMint = vaultAcct.mint;
      } else {
        throw e;
      }
    }

    // Create a prover keypair and fund with SOL
    proverKeypair = Keypair.generate();
    const transferIx = SystemProgram.transfer({
      fromPubkey: authority.publicKey,
      toPubkey: proverKeypair.publicKey,
      lamports: 2 * anchor.web3.LAMPORTS_PER_SOL,
    });
    const tx = new anchor.web3.Transaction().add(transferIx);
    await provider.sendAndConfirm(tx, []);

    // Create authority's token account and mint USDC
    authorityTokenAccount = await createAccount(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      authority.publicKey
    );

    await mintTo(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      authorityTokenAccount,
      authority.publicKey,
      1_000_000_000 // 1000 USDC
    );

    // Create prover's token account and mint USDC
    proverTokenAccount = await createAccount(
      provider.connection,
      proverKeypair,
      usdcMint,
      proverKeypair.publicKey
    );

    await mintTo(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      proverTokenAccount,
      authority.publicKey,
      100_000_000 // 100 USDC for the prover
    );

    [proverProfilePda] = PublicKey.findProgramAddressSync(
      [Buffer.from("prover"), proverKeypair.publicKey.toBuffer()],
      program.programId
    );

    [proverReputationPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("reputation"), proverKeypair.publicKey.toBuffer()],
      program.programId
    );
  });

  // =============================================
  // 1. init_staking_vault tests
  // =============================================
  describe("initStakingVault", () => {
    it("should initialize the staking vault successfully", async () => {
      // Vault may already be initialized by another test suite
      try {
        await program.methods
          .initStakingVault()
          .accounts({
            authority: authority.publicKey,
            stakingVaultInfo: stakingVaultInfoPda,
            stakingVault: stakingVaultPda,
            usdcMint,
            systemProgram: SystemProgram.programId,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .rpc();
      } catch (e: any) {
        // If already initialized, that's fine — we'll verify below
        if (!e.message?.includes("already in use")) {
          throw e;
        }
      }

      // Verify staking vault info
      const vaultInfo = await program.account.stakingVault.fetch(
        stakingVaultInfoPda
      );
      expect(vaultInfo.authority.toBase58()).to.equal(
        authority.publicKey.toBase58()
      );
      expect(vaultInfo.vaultTokenAccount.toBase58()).to.equal(
        stakingVaultPda.toBase58()
      );
      expect(vaultInfo.totalStaked.toNumber()).to.equal(0);

      // Verify the token account exists
      const vaultTokenAcct = await getAccount(
        provider.connection,
        stakingVaultPda
      );
      expect(Number(vaultTokenAcct.amount)).to.equal(0);
      expect(vaultTokenAcct.mint.toBase58()).to.equal(usdcMint.toBase58());
    });

    it("should reject duplicate initialization (StakingVaultAlreadyInitialized)", async () => {
      try {
        await program.methods
          .initStakingVault()
          .accounts({
            authority: authority.publicKey,
            stakingVaultInfo: stakingVaultInfoPda,
            stakingVault: stakingVaultPda,
            usdcMint,
            systemProgram: SystemProgram.programId,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .rpc();
        expect.fail("Should have thrown StakingVaultAlreadyInitialized error");
      } catch (err: any) {
        // Anchor throws an error for init on an already-existing account
        expect(
          err.error?.errorCode?.code === "StakingVaultAlreadyInitialized" ||
            err.message?.includes("already in use") ||
            err.message?.includes("Account already initialized")
        ).to.be.true;
      }
    });
  });

  // =============================================
  // 2. register_prover tests
  // =============================================
  describe("registerProver", () => {
    it("should register a new prover with correct profile and reputation", async () => {
      await program.methods
        .registerProver()
        .accounts({
          wallet: proverKeypair.publicKey,
          proverProfile: proverProfilePda,
          proverReputation: proverReputationPda,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([proverKeypair])
        .rpc();

      // Verify ProverProfile
      const profile = await program.account.proverProfile.fetch(
        proverProfilePda
      );
      expect(profile.wallet.toBase58()).to.equal(
        proverKeypair.publicKey.toBase58()
      );
      expect(profile.stakeAmount.toNumber()).to.equal(0);
      expect(profile.lockedAmount.toNumber()).to.equal(0);
      expect(profile.isActive).to.be.true;
      expect(profile.registeredAt.toNumber()).to.be.greaterThan(0);

      // Verify ProverReputation
      const reputation = await program.account.proverReputation.fetch(
        proverReputationPda
      );
      expect(reputation.prover.toBase58()).to.equal(
        proverKeypair.publicKey.toBase58()
      );
      expect(reputation.score.toNumber()).to.equal(100);
      expect(reputation.totalExecutions.toNumber()).to.equal(0);
      expect(reputation.successfulExecutions.toNumber()).to.equal(0);
    });

    it("should reject duplicate registration (ProverAlreadyRegistered)", async () => {
      try {
        await program.methods
          .registerProver()
          .accounts({
            wallet: proverKeypair.publicKey,
            proverProfile: proverProfilePda,
            proverReputation: proverReputationPda,
            systemProgram: SystemProgram.programId,
          } as any)
          .signers([proverKeypair])
          .rpc();
        expect.fail("Should have thrown ProverAlreadyRegistered error");
      } catch (err: any) {
        expect(
          err.error?.errorCode?.code === "ProverAlreadyRegistered" ||
            err.message?.includes("already in use")
        ).to.be.true;
      }
    });
  });

  // =============================================
  // 3. deposit_stake tests
  // =============================================
  describe("depositStake", () => {
    it("should deposit USDC into the staking vault", async () => {
      const proverBefore = await program.account.proverProfile.fetch(
        proverProfilePda
      );
      const stakeBefore = proverBefore.stakeAmount.toNumber();

      const vaultBefore = await getAccount(
        provider.connection,
        stakingVaultPda
      );
      const vaultBalBefore = Number(vaultBefore.amount);

      await program.methods
        .depositStake(DEPOSIT_AMOUNT)
        .accounts({
          wallet: proverKeypair.publicKey,
          proverProfile: proverProfilePda,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: proverTokenAccount,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([proverKeypair])
        .rpc();

      // Verify stake_amount updated
      const proverAfter = await program.account.proverProfile.fetch(
        proverProfilePda
      );
      expect(proverAfter.stakeAmount.toNumber()).to.equal(
        stakeBefore + DEPOSIT_AMOUNT.toNumber()
      );

      // Verify vault balance increased
      const vaultAfter = await getAccount(
        provider.connection,
        stakingVaultPda
      );
      expect(Number(vaultAfter.amount)).to.equal(
        vaultBalBefore + DEPOSIT_AMOUNT.toNumber()
      );
    });

    it("should reject deposit of 0 (InvalidDeposit)", async () => {
      try {
        await program.methods
          .depositStake(new BN(0))
          .accounts({
            wallet: proverKeypair.publicKey,
            proverProfile: proverProfilePda,
            stakingVaultInfo: stakingVaultInfoPda,
            stakingVault: stakingVaultPda,
            walletTokenAccount: proverTokenAccount,
            usdcMint,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .signers([proverKeypair])
          .rpc();
        expect.fail("Should have thrown InvalidDeposit error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("InvalidDeposit");
      }
    });
  });

  // =============================================
  // 4. withdraw_stake tests
  // =============================================
  describe("withdrawStake", () => {
    const WITHDRAW_AMOUNT = new BN(2_000_000); // 2 USDC

    it("should withdraw partial stake from the vault", async () => {
      const proverBefore = await program.account.proverProfile.fetch(
        proverProfilePda
      );
      const stakeBefore = proverBefore.stakeAmount.toNumber();

      const walletBefore = await getAccount(
        provider.connection,
        proverTokenAccount
      );
      const walletBalBefore = Number(walletBefore.amount);

      await program.methods
        .withdrawStake(WITHDRAW_AMOUNT)
        .accounts({
          wallet: proverKeypair.publicKey,
          proverProfile: proverProfilePda,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: proverTokenAccount,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([proverKeypair])
        .rpc();

      // Verify stake_amount decreased
      const proverAfter = await program.account.proverProfile.fetch(
        proverProfilePda
      );
      expect(proverAfter.stakeAmount.toNumber()).to.equal(
        stakeBefore - WITHDRAW_AMOUNT.toNumber()
      );

      // Verify wallet received USDC
      const walletAfter = await getAccount(
        provider.connection,
        proverTokenAccount
      );
      expect(Number(walletAfter.amount)).to.equal(
        walletBalBefore + WITHDRAW_AMOUNT.toNumber()
      );
    });

    it("should reject withdrawal exceeding available stake (InsufficientStake)", async () => {
      // Try to withdraw more than stake_amount
      const proverProfile = await program.account.proverProfile.fetch(
        proverProfilePda
      );
      const excessiveAmount = proverProfile.stakeAmount.add(new BN(1));

      try {
        await program.methods
          .withdrawStake(excessiveAmount)
          .accounts({
            wallet: proverKeypair.publicKey,
            proverProfile: proverProfilePda,
            stakingVaultInfo: stakingVaultInfoPda,
            stakingVault: stakingVaultPda,
            walletTokenAccount: proverTokenAccount,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .signers([proverKeypair])
          .rpc();
        expect.fail("Should have thrown InsufficientStake error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("InsufficientStake");
      }
    });

    it("should reject withdrawal of 0 (InvalidDeposit)", async () => {
      try {
        await program.methods
          .withdrawStake(new BN(0))
          .accounts({
            wallet: proverKeypair.publicKey,
            proverProfile: proverProfilePda,
            stakingVaultInfo: stakingVaultInfoPda,
            stakingVault: stakingVaultPda,
            walletTokenAccount: proverTokenAccount,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .signers([proverKeypair])
          .rpc();
        expect.fail("Should have thrown InvalidDeposit error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("InvalidDeposit");
      }
    });
  });

  // =============================================
  // 5. Full flow: register -> deposit -> query -> withdraw
  // =============================================
  describe("full flow (register -> deposit -> query -> withdraw)", () => {
    let flowProver: Keypair;
    let flowProverTokenAccount: PublicKey;
    let flowProverProfilePda: PublicKey;
    let flowProverReputationPda: PublicKey;

    before(async () => {
      // Create a fresh prover for the flow test
      flowProver = Keypair.generate();

      // Fund with SOL
      const solTx = new anchor.web3.Transaction().add(
        SystemProgram.transfer({
          fromPubkey: authority.publicKey,
          toPubkey: flowProver.publicKey,
          lamports: 2 * anchor.web3.LAMPORTS_PER_SOL,
        })
      );
      await provider.sendAndConfirm(solTx, []);

      // Create token account and mint USDC
      flowProverTokenAccount = await createAccount(
        provider.connection,
        flowProver,
        usdcMint,
        flowProver.publicKey
      );

      await mintTo(
        provider.connection,
        (authority as any).payer,
        usdcMint,
        flowProverTokenAccount,
        authority.publicKey,
        50_000_000 // 50 USDC
      );

      // Derive PDAs
      [flowProverProfilePda] = PublicKey.findProgramAddressSync(
        [Buffer.from("prover"), flowProver.publicKey.toBuffer()],
        program.programId
      );

      [flowProverReputationPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("reputation"), flowProver.publicKey.toBuffer()],
        program.programId
      );
    });

    it("should complete full lifecycle: register -> deposit -> query -> withdraw", async () => {
      // Step 1: Register prover
      await program.methods
        .registerProver()
        .accounts({
          wallet: flowProver.publicKey,
          proverProfile: flowProverProfilePda,
          proverReputation: flowProverReputationPda,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([flowProver])
        .rpc();

      // Verify registration
      const profileAfterReg = await program.account.proverProfile.fetch(
        flowProverProfilePda
      );
      expect(profileAfterReg.stakeAmount.toNumber()).to.equal(0);
      expect(profileAfterReg.isActive).to.be.true;

      // Step 2: Deposit stake
      const depositAmt = new BN(10_000_000); // 10 USDC
      await program.methods
        .depositStake(depositAmt)
        .accounts({
          wallet: flowProver.publicKey,
          proverProfile: flowProverProfilePda,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: flowProverTokenAccount,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([flowProver])
        .rpc();

      // Step 3: Query and verify state
      const profileAfterDep = await program.account.proverProfile.fetch(
        flowProverProfilePda
      );
      expect(profileAfterDep.stakeAmount.toNumber()).to.equal(
        depositAmt.toNumber()
      );
      expect(profileAfterDep.lockedAmount.toNumber()).to.equal(0);
      expect(profileAfterDep.isActive).to.be.true;
      expect(profileAfterDep.wallet.toBase58()).to.equal(
        flowProver.publicKey.toBase58()
      );

      const reputation = await program.account.proverReputation.fetch(
        flowProverReputationPda
      );
      expect(reputation.score.toNumber()).to.equal(100);
      expect(reputation.prover.toBase58()).to.equal(
        flowProver.publicKey.toBase58()
      );

      // Verify vault balance
      const vaultAcct = await getAccount(provider.connection, stakingVaultPda);
      expect(Number(vaultAcct.amount)).to.be.greaterThanOrEqual(
        depositAmt.toNumber()
      );

      // Step 4: Withdraw partial stake
      const withdrawAmt = new BN(3_000_000); // 3 USDC
      const walletBefore = Number(
        (await getAccount(provider.connection, flowProverTokenAccount)).amount
      );

      await program.methods
        .withdrawStake(withdrawAmt)
        .accounts({
          wallet: flowProver.publicKey,
          proverProfile: flowProverProfilePda,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: flowProverTokenAccount,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([flowProver])
        .rpc();

      // Verify final state
      const profileFinal = await program.account.proverProfile.fetch(
        flowProverProfilePda
      );
      expect(profileFinal.stakeAmount.toNumber()).to.equal(
        depositAmt.sub(withdrawAmt).toNumber()
      );

      const walletAfter = Number(
        (await getAccount(provider.connection, flowProverTokenAccount)).amount
      );
      expect(walletAfter).to.equal(walletBefore + withdrawAmt.toNumber());
    });
  });
});
