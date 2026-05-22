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
  getOrCreateAssociatedTokenAccount,
  mintTo,
  getAccount,
} from "@solana/spl-token";
import { expect } from "chai";
import { Keypair, SystemProgram, PublicKey } from "@solana/web3.js";

describe("nexum-v3-phase3 (challenge + slashing + timeout + abandon)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.nexum as Program<Nexum>;
  const authority = provider.wallet;

  let usdcMint: PublicKey;
  let authorityTokenAccount: PublicKey;

  // Prover keypair
  let proverKeypair: Keypair;
  let proverTokenAccount: PublicKey;

  // Challenger keypair (third party)
  let challengerKeypair: Keypair;
  let challengerTokenAccount: PublicKey;

  // Arbiter keypair (authority acts as arbiter for tests)
  let arbiterKeypair: Keypair;

  // PDA addresses
  let stakingVaultInfoPda: PublicKey;
  let stakingVaultPda: PublicKey;
  let proverProfilePda: PublicKey;
  let proverReputationPda: PublicKey;
  let arbiterConfigPda: PublicKey;

  const DEPOSIT_AMOUNT = new BN(50_000_000); // 50 USDC

  function makeSeed(seed: string): Buffer {
    const buf = Buffer.alloc(32, 0);
    Buffer.from(seed, "utf-8").copy(buf);
    return buf;
  }

  async function taskPdaFor(seed: string): Promise<PublicKey> {
    const userSeed = makeSeed(seed);
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from("task"), authority.publicKey.toBuffer(), userSeed],
      program.programId
    );
    return pda;
  }

  function escrowFor(taskPda: PublicKey): PublicKey {
    return anchor.utils.token.associatedAddress({
      mint: usdcMint,
      owner: taskPda,
    });
  }

  function execRecordPda(taskPda: PublicKey, cycle: number): PublicKey {
    const cycleBuf = Buffer.alloc(8);
    cycleBuf.writeBigUInt64LE(BigInt(cycle));
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from("exec"), taskPda.toBuffer(), cycleBuf],
      program.programId
    );
    return pda;
  }

  function disputePda(taskPda: PublicKey, cycle: number): PublicKey {
    const cycleBuf = Buffer.alloc(8);
    cycleBuf.writeBigUInt64LE(BigInt(cycle));
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from("dispute"), taskPda.toBuffer(), cycleBuf],
      program.programId
    );
    return pda;
  }

  // Helper: create a V2 task in Bidding state, assign lease, and execute once
  async function setupActiveTaskWithExecution(
    seed: string,
    maxExecutions = 10,
    maxFee = 500_000,
    initialDeposit = 10_000_000
  ) {
    const taskPda = await taskPdaFor(seed);
    const escrowAta = escrowFor(taskPda);
    const taskHash = Buffer.alloc(32, 0);
    taskHash.write(seed);

    await program.methods
      .createTaskV2(
        Array.from(makeSeed(seed)),
        { llmAnalysis: {} },
        "0 */6 * * *",
        Array.from(taskHash),
        PublicKey.default, // Bidding
        new BN(100_000), // base_fee
        new BN(0),
        new BN(0),
        new BN(maxFee),
        new BN(maxExecutions),
        new BN(initialDeposit),
        new BN(maxExecutions) // lease_cycles
      )
      .accounts({
        owner: authority.publicKey,
        taskState: taskPda,
        escrow: escrowAta,
        ownerTokenAccount: authorityTokenAccount,
        usdcMint,
        rent: anchor.web3.SYSVAR_RENT_PUBKEY,
        systemProgram: SystemProgram.programId,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        associatedTokenProgram: anchor.utils.token.ASSOCIATED_TOKEN_PROGRAM_ID,
      } as any)
      .rpc();

    // Assign lease
    await program.methods
      .assignTaskLease(proverKeypair.publicKey, new BN(maxExecutions))
      .accounts({
        owner: authority.publicKey,
        taskState: taskPda,
        proverProfile: proverProfilePda,
        proverReputation: proverReputationPda,
      } as any)
      .rpc();

    // Execute cycle 0
    const execRecord = execRecordPda(taskPda, 0);
    const resultHash = Buffer.alloc(32, 0);
    resultHash.write(`${seed}-res-0`);
    const apiResponseHash = Buffer.alloc(32, 0);
    apiResponseHash.write(`${seed}-api-0`);

    await program.methods
      .recordExecutionV2(
        new BN(0),
        Array.from(resultHash),
        "QmResultCID00000000000000000000000000000000000000000",
        new BN(1000),
        Array.from(apiResponseHash),
        "QmApiCID0000000000000000000000000000000000000000000"
      )
      .accounts({
        prover: proverKeypair.publicKey,
        taskState: taskPda,
        executionRecord: execRecord,
        escrow: escrowAta,
        systemProgram: SystemProgram.programId,
      } as any)
      .signers([proverKeypair])
      .rpc();

    return { taskPda, escrowAta };
  }

  // ---------- Setup ----------
  before(async () => {
    // Derive PDAs
    [stakingVaultInfoPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("staking-vault-info")],
      program.programId
    );
    [stakingVaultPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("staking-vault")],
      program.programId
    );
    [arbiterConfigPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("arbiter-config")],
      program.programId
    );

    // Get or create vault + mint
    try {
      const vaultInfo = await program.account.stakingVault.fetch(
        stakingVaultInfoPda
      );
      const vaultAcct = await getAccount(
        provider.connection,
        vaultInfo.vaultTokenAccount
      );
      usdcMint = vaultAcct.mint;
    } catch {
      usdcMint = await createMint(
        provider.connection,
        (authority as any).payer,
        authority.publicKey,
        authority.publicKey,
        6
      );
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
    }

    // Fund and create token accounts
    const authorityAta = await getOrCreateAssociatedTokenAccount(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      authority.publicKey
    );
    authorityTokenAccount = authorityAta.address;
    await mintTo(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      authorityTokenAccount,
      authority.publicKey,
      5_000_000_000 // 5000 USDC
    );

    // Prover
    proverKeypair = Keypair.generate();
    await provider.sendAndConfirm(
      new anchor.web3.Transaction().add(
        SystemProgram.transfer({
          fromPubkey: authority.publicKey,
          toPubkey: proverKeypair.publicKey,
          lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
        })
      ),
      []
    );
    const proverAta = await getOrCreateAssociatedTokenAccount(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      proverKeypair.publicKey
    );
    proverTokenAccount = proverAta.address;
    await mintTo(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      proverTokenAccount,
      authority.publicKey,
      200_000_000
    );

    // Challenger (third party)
    challengerKeypair = Keypair.generate();
    await provider.sendAndConfirm(
      new anchor.web3.Transaction().add(
        SystemProgram.transfer({
          fromPubkey: authority.publicKey,
          toPubkey: challengerKeypair.publicKey,
          lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
        })
      ),
      []
    );
    const challengerAta = await getOrCreateAssociatedTokenAccount(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      challengerKeypair.publicKey
    );
    challengerTokenAccount = challengerAta.address;
    await mintTo(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      challengerTokenAccount,
      authority.publicKey,
      100_000_000 // 100 USDC for dispute bonds
    );

    // Arbiter (use authority as the arbiter for tests)
    arbiterKeypair = Keypair.generate();
    await provider.sendAndConfirm(
      new anchor.web3.Transaction().add(
        SystemProgram.transfer({
          fromPubkey: authority.publicKey,
          toPubkey: arbiterKeypair.publicKey,
          lamports: 1 * anchor.web3.LAMPORTS_PER_SOL,
        })
      ),
      []
    );

    // Derive prover PDAs
    [proverProfilePda] = PublicKey.findProgramAddressSync(
      [Buffer.from("prover"), proverKeypair.publicKey.toBuffer()],
      program.programId
    );
    [proverReputationPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("reputation"), proverKeypair.publicKey.toBuffer()],
      program.programId
    );

    // Register prover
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

    // Deposit stake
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

    // Initialize arbiter config (authority + 2 others, threshold = 2 per PRD §5.2)
    try {
      await program.methods
        .initArbiterConfig(
          authority.publicKey,
          arbiterKeypair.publicKey,
          proverKeypair.publicKey, // third arbiter = prover for simplicity
          2 // PRD: 2/3 multisig
        )
        .accounts({
          authority: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          systemProgram: SystemProgram.programId,
        } as any)
        .rpc();
    } catch (e: any) {
      // Already initialized — that's fine
      if (!e.error?.errorCode?.code?.includes("already in use")) {
        throw e;
      }
    }
  });

  // =============================================
  // 1. init_arbiter_config
  // =============================================
  describe("initArbiterConfig", () => {
    it("should have arbiter config initialized", async () => {
      const config = await program.account.arbiterConfig.fetch(arbiterConfigPda);
      expect(config.threshold).to.equal(2);
      expect(config.arbiters).to.have.length(3);
      expect(config.arbiters[0].toBase58()).to.equal(
        authority.publicKey.toBase58()
      );
    });

    it("should reject re-initialization", async () => {
      try {
        await program.methods
          .initArbiterConfig(
            authority.publicKey,
            arbiterKeypair.publicKey,
            proverKeypair.publicKey,
            2
          )
          .accounts({
            authority: authority.publicKey,
            arbiterConfig: arbiterConfigPda,
            systemProgram: SystemProgram.programId,
          } as any)
          .rpc();
        expect.fail("Should have thrown error for re-initialization");
      } catch (err: any) {
        // Account already initialized
        expect(err).to.exist;
      }
    });
  });

  // =============================================
  // 2. challenge_execution
  // =============================================
  describe("challengeExecution", () => {
    const CHALLENGE_SEED = "p3-challenge";

    it("should challenge an execution within freeze window", async () => {
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(
        CHALLENGE_SEED
      );

      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("evidence-001");

      const disputePdaAddr = disputePda(taskPda, 0);
      const execRecord = execRecordPda(taskPda, 0);

      const challengerBalanceBefore = Number(
        (await getAccount(provider.connection, challengerTokenAccount)).amount
      );

      await program.methods
        .challengeExecution(new BN(0), Array.from(evidenceHash))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: taskPda,
          executionRecord: execRecord,
          dispute: disputePdaAddr,
          challengerTokenAccount,
          escrow: escrowAta,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([challengerKeypair])
        .rpc();

      // Verify dispute was created
      const dispute = await program.account.dispute.fetch(disputePdaAddr);
      expect(dispute.challenger.toBase58()).to.equal(
        challengerKeypair.publicKey.toBase58()
      );
      expect(dispute.prover.toBase58()).to.equal(
        proverKeypair.publicKey.toBase58()
      );
      expect(dispute.cycle.toNumber()).to.equal(0);
      expect(dispute.disputeBond.toNumber()).to.equal(10_000_000); // 10 USDC
      expect(dispute.resolved).to.be.false;

      // Verify bond was transferred from challenger to escrow
      const challengerBalanceAfter = Number(
        (await getAccount(provider.connection, challengerTokenAccount)).amount
      );
      expect(challengerBalanceBefore - challengerBalanceAfter).to.equal(
        10_000_000
      );
    });

    it("should reject duplicate challenge on same cycle", async () => {
      const taskPda = await taskPdaFor(CHALLENGE_SEED);
      const escrowAta = escrowFor(taskPda);
      const disputePdaAddr = disputePda(taskPda, 0);
      const execRecord = execRecordPda(taskPda, 0);

      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("evidence-dup");

      try {
        await program.methods
          .challengeExecution(new BN(0), Array.from(evidenceHash))
          .accounts({
            challenger: challengerKeypair.publicKey,
            taskState: taskPda,
            executionRecord: execRecord,
            dispute: disputePdaAddr,
            challengerTokenAccount,
            escrow: escrowAta,
            usdcMint,
            systemProgram: SystemProgram.programId,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .signers([challengerKeypair])
          .rpc();
        expect.fail("Should have thrown AlreadyChallenged error");
      } catch (err: any) {
        // PDA already exists — init will fail
        expect(err).to.exist;
      }
    });
  });

  // =============================================
  // 3. resolve_dispute — prover guilty
  // =============================================
  describe("resolveDispute (prover guilty)", () => {
    const GUILTY_SEED = "p3-guilty";

    it("should resolve dispute with prover guilty", async () => {
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(
        GUILTY_SEED
      );

      // Challenge
      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("guilty-evidence");
      const disputePdaAddr = disputePda(taskPda, 0);
      const execRecord = execRecordPda(taskPda, 0);

      await program.methods
        .challengeExecution(new BN(0), Array.from(evidenceHash))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: taskPda,
          executionRecord: execRecord,
          dispute: disputePdaAddr,
          challengerTokenAccount,
          escrow: escrowAta,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([challengerKeypair])
        .rpc();

      const escrowBefore = Number(
        (await getAccount(provider.connection, escrowAta)).amount
      );
      const ownerBalanceBefore = Number(
        (await getAccount(provider.connection, authorityTokenAccount)).amount
      );
      const challengerBalanceBefore = Number(
        (await getAccount(provider.connection, challengerTokenAccount)).amount
      );

      // Resolve: prover guilty
      await program.methods
        .resolveDispute(true)
        .accounts({
          arbiter: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          dispute: disputePdaAddr,
          taskState: taskPda,
          escrow: escrowAta,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          proverProfile: proverProfilePda,
          proverReputation: proverReputationPda,
          challengerTokenAccount,
          ownerTokenAccount: authorityTokenAccount,
          proverTokenAccount,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      // Verify dispute resolved
      const dispute = await program.account.dispute.fetch(disputePdaAddr);
      expect(dispute.resolved).to.be.true;

      // Verify task → ReBidding
      const task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ reBidding: {} });
      expect(task.leaseProver.toBase58()).to.equal(PublicKey.default.toBase58());
      expect(task.frozenAmount.toNumber()).to.equal(0);

      // Verify slashing from Staking Vault (PRD §5.3)
      // per_task_stake = max_fee(500k) × multiplier(150) × remaining_cycles(10) / 100 = 7_500_000
      // Challenger gets 75% of per_task_stake = 5_625_000 + bond returned = 10_000_000
      // Owner gets 25% of per_task_stake = 1_875_000 + frozen refund = 100_000
      const ownerBalanceAfter = Number(
        (await getAccount(provider.connection, authorityTokenAccount)).amount
      );
      const challengerBalanceAfter = Number(
        (await getAccount(provider.connection, challengerTokenAccount)).amount
      );

      // After setupActiveTaskWithExecution executes cycle 0, executions_done = 1
      // remaining_cycles = 10 - 1 = 9
      // per_task_stake = max_fee(500k) × multiplier(150) × remaining(9) / 100 = 6_750_000
      const frozenAmount = 100_000;
      const perTaskStake = 6_750_000;
      const challengerShare = Math.floor(perTaskStake * 75 / 100); // 5_062_500
      const ownerShare = perTaskStake - challengerShare; // 1_687_500
      const bond = 10_000_000;

      // Challenger: receives challenger_share + bond returned
      // (balanceBefore was captured AFTER bond was paid during challenge)
      expect(challengerBalanceAfter - challengerBalanceBefore).to.equal(
        challengerShare + bond
      );
      // Owner: +owner_share + frozen refund
      expect(ownerBalanceAfter - ownerBalanceBefore).to.equal(
        ownerShare + frozenAmount
      );

      // Verify prover reputation decreased
      const rep = await program.account.proverReputation.fetch(
        proverReputationPda
      );
      expect(rep.challengeLost.toNumber()).to.be.greaterThan(0);
    });
  });

  // =============================================
  // 4. resolve_dispute — prover innocent
  // =============================================
  describe("resolveDispute (prover innocent)", () => {
    const INNOCENT_SEED = "p3-innocent";

    it("should resolve dispute with prover innocent", async () => {
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(
        INNOCENT_SEED
      );

      // Challenge
      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("innocent-evidence");
      const disputePdaAddr = disputePda(taskPda, 0);
      const execRecord = execRecordPda(taskPda, 0);

      await program.methods
        .challengeExecution(new BN(0), Array.from(evidenceHash))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: taskPda,
          executionRecord: execRecord,
          dispute: disputePdaAddr,
          challengerTokenAccount,
          escrow: escrowAta,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([challengerKeypair])
        .rpc();

      const proverBalanceBefore = Number(
        (await getAccount(provider.connection, proverTokenAccount)).amount
      );

      // Resolve: prover innocent
      await program.methods
        .resolveDispute(false)
        .accounts({
          arbiter: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          dispute: disputePdaAddr,
          taskState: taskPda,
          escrow: escrowAta,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          proverProfile: proverProfilePda,
          proverReputation: proverReputationPda,
          challengerTokenAccount,
          ownerTokenAccount: authorityTokenAccount,
          proverTokenAccount,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      // Verify dispute resolved
      const dispute = await program.account.dispute.fetch(disputePdaAddr);
      expect(dispute.resolved).to.be.true;

      // Verify prover received bond + frozen
      const proverBalanceAfter = Number(
        (await getAccount(provider.connection, proverTokenAccount)).amount
      );
      // frozen_amount = base_fee = 100_000
      // Bond (10 USDC) + frozen → prover
      expect(proverBalanceAfter - proverBalanceBefore).to.equal(
        10_000_000 + 100_000
      );

      // Verify task remains Active (not ReBidding)
      const task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });
      expect(task.frozenAmount.toNumber()).to.equal(0);
    });
  });

  // =============================================
  // 5. resolve_dispute — only arbiter can call
  // =============================================
  describe("resolveDispute (access control)", () => {
    const AC_SEED = "p3-ac";

    it("should reject non-arbiter caller", async () => {
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(AC_SEED);

      // Challenge first
      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("ac-evidence");
      const disputePdaAddr = disputePda(taskPda, 0);
      const execRecord = execRecordPda(taskPda, 0);

      await program.methods
        .challengeExecution(new BN(0), Array.from(evidenceHash))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: taskPda,
          executionRecord: execRecord,
          dispute: disputePdaAddr,
          challengerTokenAccount,
          escrow: escrowAta,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([challengerKeypair])
        .rpc();

      // Try to resolve with non-arbiter (challenger is not an arbiter)
      try {
        await program.methods
          .resolveDispute(true)
          .accounts({
            arbiter: challengerKeypair.publicKey,
            arbiterConfig: arbiterConfigPda,
            dispute: disputePdaAddr,
            taskState: taskPda,
            escrow: escrowAta,
            stakingVaultInfo: stakingVaultInfoPda,
            stakingVault: stakingVaultPda,
            proverProfile: proverProfilePda,
            proverReputation: proverReputationPda,
            challengerTokenAccount,
            ownerTokenAccount: authorityTokenAccount,
            proverTokenAccount,
            usdcMint,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .signers([challengerKeypair])
          .rpc();
        expect.fail("Should have thrown InvalidArbiterSignature error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("InvalidArbiterSignature");
      }
    });
  });

  // =============================================
  // 6. claim_execution_timeout
  // =============================================
  describe("claimExecutionTimeout", () => {
    const TIMEOUT_SEED = "p3-timeout";

    it("should reject timeout claim when not timed out", async () => {
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(
        TIMEOUT_SEED
      );

      // Try to claim timeout immediately (should fail — just executed)
      try {
        await program.methods
          .claimExecutionTimeout()
          .accounts({
            caller: authority.publicKey,
            taskState: taskPda,
            escrow: escrowAta,
            ownerTokenAccount: authorityTokenAccount,
            proverProfile: proverProfilePda,
            proverReputation: proverReputationPda,
            usdcMint,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .rpc();
        expect.fail("Should have thrown NotTimedOut error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("NotTimedOut");
      }
    });

    it("should reject timeout claim on non-Active task", async () => {
      // Create a Bidding task (not Active)
      const seed = "p3-timeout-bid";
      const taskPda = await taskPdaFor(seed);
      const escrowAta = escrowFor(taskPda);
      const taskHash = Buffer.alloc(32, 0);
      taskHash.write("timeout-bid");

      await program.methods
        .createTaskV2(
          Array.from(makeSeed(seed)),
          { httpFetch: {} },
          "0 */12 * * *",
          Array.from(taskHash),
          PublicKey.default,
          new BN(50_000),
          new BN(0),
          new BN(0),
          new BN(200_000),
          new BN(5),
          new BN(2_000_000),
          new BN(5)
        )
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          escrow: escrowAta,
          ownerTokenAccount: authorityTokenAccount,
          usdcMint,
          rent: anchor.web3.SYSVAR_RENT_PUBKEY,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          associatedTokenProgram: anchor.utils.token.ASSOCIATED_TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      try {
        await program.methods
          .claimExecutionTimeout()
          .accounts({
            caller: authority.publicKey,
            taskState: taskPda,
            escrow: escrowAta,
            ownerTokenAccount: authorityTokenAccount,
            proverProfile: proverProfilePda,
            proverReputation: proverReputationPda,
            usdcMint,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .rpc();
        expect.fail("Should have thrown TaskNotActive error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("TaskNotActive");
      }
    });
  });

  // =============================================
  // 7. abandon_task
  // =============================================
  describe("abandonTask", () => {
    const ABANDON_SEED = "p3-abandon";

    it("should reject abandon when consecutive_user_failures < 3", async () => {
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(
        ABANDON_SEED
      );

      try {
        await program.methods
          .abandonTask()
          .accounts({
            prover: proverKeypair.publicKey,
            taskState: taskPda,
            escrow: escrowAta,
            ownerTokenAccount: authorityTokenAccount,
            proverProfile: proverProfilePda,
            proverReputation: proverReputationPda,
            usdcMint,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .signers([proverKeypair])
          .rpc();
        expect.fail("Should have thrown AbandonThresholdNotMet error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("AbandonThresholdNotMet");
      }
    });

    it("should reject abandon by non-lease-prover", async () => {
      const taskPda = await taskPdaFor(ABANDON_SEED);
      const escrowAta = escrowFor(taskPda);

      try {
        await program.methods
          .abandonTask()
          .accounts({
            prover: authority.publicKey, // not the lease prover
            taskState: taskPda,
            escrow: escrowAta,
            ownerTokenAccount: authorityTokenAccount,
            proverProfile: proverProfilePda,
            proverReputation: proverReputationPda,
            usdcMint,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .rpc();
        expect.fail("Should have thrown NotLeaseProver error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("NotLeaseProver");
      }
    });
  });

  // =============================================
  // 8. Full Phase 3 flow
  // =============================================
  describe("full Phase 3 flow", () => {
    // Dedicated prover for this test to avoid cumulative locked_amount issues
    let flowProver: Keypair;
    let flowProverProfile: PublicKey;
    let flowProverReputation: PublicKey;
    let flowProverToken: PublicKey;

    before(async () => {
      flowProver = Keypair.generate();
      await provider.sendAndConfirm(
        new anchor.web3.Transaction().add(
          SystemProgram.transfer({
            fromPubkey: authority.publicKey,
            toPubkey: flowProver.publicKey,
            lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
          })
        ),
        []
      );

      [flowProverProfile] = PublicKey.findProgramAddressSync(
        [Buffer.from("prover"), flowProver.publicKey.toBuffer()],
        program.programId
      );
      [flowProverReputation] = PublicKey.findProgramAddressSync(
        [Buffer.from("reputation"), flowProver.publicKey.toBuffer()],
        program.programId
      );

      const flowAta = await getOrCreateAssociatedTokenAccount(
        provider.connection,
        (authority as any).payer,
        usdcMint,
        flowProver.publicKey
      );
      flowProverToken = flowAta.address;
      await mintTo(
        provider.connection,
        (authority as any).payer,
        usdcMint,
        flowProverToken,
        authority.publicKey,
        200_000_000
      );

      // Register + deposit
      await program.methods
        .registerProver()
        .accounts({
          wallet: flowProver.publicKey,
          proverProfile: flowProverProfile,
          proverReputation: flowProverReputation,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([flowProver])
        .rpc();

      await program.methods
        .depositStake(new BN(50_000_000))
        .accounts({
          wallet: flowProver.publicKey,
          proverProfile: flowProverProfile,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: flowProverToken,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([flowProver])
        .rpc();
    });

    it("should complete: create → assign → execute → challenge → resolve (guilty) → re-assign", async () => {
      const seed = "p3-full-flow";
      const taskPda = await taskPdaFor(seed);
      const escrowAta = escrowFor(taskPda);
      const taskHash = Buffer.alloc(32, 0);
      taskHash.write("p3-full");

      // Step 1: Create Bidding task
      await program.methods
        .createTaskV2(
          Array.from(makeSeed(seed)),
          { llmAnalysis: {} },
          "0 */3 * * *",
          Array.from(taskHash),
          PublicKey.default,
          new BN(100_000),
          new BN(0),
          new BN(0),
          new BN(500_000),
          new BN(20),
          new BN(10_000_000),
          new BN(20)
        )
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          escrow: escrowAta,
          ownerTokenAccount: authorityTokenAccount,
          usdcMint,
          rent: anchor.web3.SYSVAR_RENT_PUBKEY,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          associatedTokenProgram: anchor.utils.token.ASSOCIATED_TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      // Step 2: Assign lease
      await program.methods
        .assignTaskLease(flowProver.publicKey, new BN(20))
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          proverProfile: flowProverProfile,
          proverReputation: flowProverReputation,
        } as any)
        .rpc();

      let task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });

      // Step 3: Execute
      const execRecord = execRecordPda(taskPda, 0);
      const resultHash = Buffer.alloc(32, 0);
      resultHash.write("p3-flow-res");
      const apiResponseHash = Buffer.alloc(32, 0);
      apiResponseHash.write("p3-flow-api");

      await program.methods
        .recordExecutionV2(
          new BN(0),
          Array.from(resultHash),
          "QmP3FlowResult000000000000000000000000000000000000",
          new BN(500),
          Array.from(apiResponseHash),
          "QmP3FlowAPI000000000000000000000000000000000000000"
        )
        .accounts({
          prover: flowProver.publicKey,
          taskState: taskPda,
          executionRecord: execRecord,
          escrow: escrowAta,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([flowProver])
        .rpc();

      task = await program.account.taskState.fetch(taskPda);
      expect(task.frozenAmount.toNumber()).to.equal(100_000); // base_fee

      // Step 4: Challenge
      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("p3-flow-evidence");
      const disputePdaAddr = disputePda(taskPda, 0);

      await program.methods
        .challengeExecution(new BN(0), Array.from(evidenceHash))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: taskPda,
          executionRecord: execRecord,
          dispute: disputePdaAddr,
          challengerTokenAccount,
          escrow: escrowAta,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([challengerKeypair])
        .rpc();

      // Step 5: Resolve (prover guilty)
      await program.methods
        .resolveDispute(true)
        .accounts({
          arbiter: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          dispute: disputePdaAddr,
          taskState: taskPda,
          escrow: escrowAta,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          proverProfile: flowProverProfile,
          proverReputation: flowProverReputation,
          challengerTokenAccount,
          ownerTokenAccount: authorityTokenAccount,
          proverTokenAccount: flowProverToken,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ reBidding: {} });
      expect(task.frozenAmount.toNumber()).to.equal(0);
      expect(task.leaseProver.toBase58()).to.equal(PublicKey.default.toBase58());

      // Step 6: Re-assign lease (new bidding cycle)
      await program.methods
        .assignTaskLease(flowProver.publicKey, new BN(20))
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          proverProfile: flowProverProfile,
          proverReputation: flowProverReputation,
        } as any)
        .rpc();

      task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });
      expect(task.leaseProver.toBase58()).to.equal(
        flowProver.publicKey.toBase58()
      );
    });
  });
});
