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

describe("nexum-v2-phase2 (bidding + lease + execution)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.nexum as Program<Nexum>;
  const authority = provider.wallet;

  let usdcMint: PublicKey;
  let authorityTokenAccount: PublicKey;

  // Prover keypair (unique to this test suite)
  let proverKeypair: Keypair;
  let proverTokenAccount: PublicKey;

  // PDA addresses
  let stakingVaultInfoPda: PublicKey;
  let stakingVaultPda: PublicKey;
  let proverProfilePda: PublicKey;
  let proverReputationPda: PublicKey;

  const DEPOSIT_AMOUNT = new BN(50_000_000); // 50 USDC for staking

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

  // ---------- Setup (runs once before all tests) ----------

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

    // Fetch the vault's mint (vault must already exist from Phase 1 or prior setup)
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
      // Vault doesn't exist yet — create one with a fresh mint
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

    // Create a prover keypair and fund with SOL
    proverKeypair = Keypair.generate();
    const transferIx = SystemProgram.transfer({
      fromPubkey: authority.publicKey,
      toPubkey: proverKeypair.publicKey,
      lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
    });
    const tx = new anchor.web3.Transaction().add(transferIx);
    await provider.sendAndConfirm(tx, []);

    // Create authority's token account and mint USDC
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
      1_000_000_000
    );

    // Create prover's token account and mint USDC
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

    [proverProfilePda] = PublicKey.findProgramAddressSync(
      [Buffer.from("prover"), proverKeypair.publicKey.toBuffer()],
      program.programId
    );

    [proverReputationPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("reputation"), proverKeypair.publicKey.toBuffer()],
      program.programId
    );

    // --- Register prover ---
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

    // --- Deposit stake ---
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

    // Verify stake was deposited
    const profile = await program.account.proverProfile.fetch(proverProfilePda);
    expect(profile.stakeAmount.toNumber()).to.be.greaterThanOrEqual(
      DEPOSIT_AMOUNT.toNumber()
    );
  });

  // =============================================
  // 1. create_task_v2 — Bidding mode
  // =============================================
  describe("createTaskV2 (Bidding mode)", () => {
    it("should create a V2 task in Bidding state", async () => {
      const taskPda = await taskPdaFor("p2-bid");
      const escrowAta = escrowFor(taskPda);
      const taskHash = Buffer.alloc(32, 0);
      taskHash.write("bid-hash");

      await program.methods
        .createTaskV2(
          Array.from(makeSeed("p2-bid")),
          { llmAnalysis: {} },
          "0 */6 * * *",
          Array.from(taskHash),
          PublicKey.default, // Bidding mode
          new BN(100_000), // base_fee
          new BN(0),
          new BN(0),
          new BN(500_000), // max_fee
          new BN(10), // max_executions
          new BN(5_000_000), // initial_deposit
          new BN(10) // lease_cycles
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

      const task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ bidding: {} });
      expect(task.prover.toBase58()).to.equal(PublicKey.default.toBase58());
      expect(task.frozenAmount.toNumber()).to.equal(0);
      expect(task.baseFee.toNumber()).to.equal(100_000);
      expect(task.maxExecutions.toNumber()).to.equal(10);
    });

    it("should verify escrow received initial deposit", async () => {
      const taskPda = await taskPdaFor("p2-bid");
      const escrowAta = escrowFor(taskPda);
      const escrow = await getAccount(provider.connection, escrowAta);
      expect(Number(escrow.amount)).to.equal(5_000_000);
    });
  });

  // =============================================
  // 2. assign_task_lease
  // =============================================
  describe("assignTaskLease", () => {
    it("should assign lease to prover and change to Active", async () => {
      const taskPda = await taskPdaFor("p2-bid");

      await program.methods
        .assignTaskLease(proverKeypair.publicKey, new BN(10))
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          proverProfile: proverProfilePda,
          proverReputation: proverReputationPda,
        } as any)
        .rpc();

      const task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });
      expect(task.leaseProver.toBase58()).to.equal(
        proverKeypair.publicKey.toBase58()
      );

      // Verify prover stake was locked
      const profile = await program.account.proverProfile.fetch(
        proverProfilePda
      );
      expect(profile.lockedAmount.toNumber()).to.be.greaterThan(0);
    });

    it("should reject assigning lease when task is already Active", async () => {
      const taskPda = await taskPdaFor("p2-bid");

      try {
        await program.methods
          .assignTaskLease(proverKeypair.publicKey, new BN(10))
          .accounts({
            owner: authority.publicKey,
            taskState: taskPda,
            proverProfile: proverProfilePda,
            proverReputation: proverReputationPda,
          } as any)
          .rpc();
        expect.fail("Should have thrown TaskNotBidding error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("TaskNotBidding");
      }
    });
  });

  // =============================================
  // 3. record_execution_v2
  // =============================================
  describe("recordExecutionV2", () => {
    it("should record execution V2 and mark frozen amount", async () => {
      const taskPda = await taskPdaFor("p2-bid");
      const escrowAta = escrowFor(taskPda);

      const taskBefore = await program.account.taskState.fetch(taskPda);
      const cycle = taskBefore.executionsDone.toNumber();

      const cycleBuf = Buffer.alloc(8);
      cycleBuf.writeBigUInt64LE(BigInt(cycle));
      const [execRecord] = PublicKey.findProgramAddressSync(
        [Buffer.from("exec"), taskPda.toBuffer(), cycleBuf],
        program.programId
      );

      const resultHash = Buffer.alloc(32, 0);
      resultHash.write("res-v2-c0");
      const apiResponseHash = Buffer.alloc(32, 0);
      apiResponseHash.write("api-v2-c0");

      await program.methods
        .recordExecutionV2(
          new BN(cycle),
          Array.from(resultHash),
          "QmV2ResultCID0000000000000000000000000000000000000000",
          new BN(1000),
          Array.from(apiResponseHash),
          "QmV2ApiCID000000000000000000000000000000000000000000"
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

      const taskAfter = await program.account.taskState.fetch(taskPda);
      expect(taskAfter.executionsDone.toNumber()).to.equal(cycle + 1);
      expect(taskAfter.frozenAmount.toNumber()).to.equal(100_000); // max_fee_per_execution
      expect(taskAfter.lastExecutedAt.toNumber()).to.be.greaterThan(0);

      // Verify execution record
      const exec = await program.account.executionRecord.fetch(execRecord);
      expect(exec.cycle.toNumber()).to.equal(cycle);
      expect(exec.feePaid.toNumber()).to.equal(100_000);
      expect(exec.prover.toBase58()).to.equal(
        proverKeypair.publicKey.toBase58()
      );
    });

    it("should reject execution by non-lease-prover", async () => {
      const taskPda = await taskPdaFor("p2-bid");
      const escrowAta = escrowFor(taskPda);

      const taskBefore = await program.account.taskState.fetch(taskPda);
      const cycle = taskBefore.executionsDone.toNumber();

      const cycleBuf = Buffer.alloc(8);
      cycleBuf.writeBigUInt64LE(BigInt(cycle));
      const [execRecord] = PublicKey.findProgramAddressSync(
        [Buffer.from("exec"), taskPda.toBuffer(), cycleBuf],
        program.programId
      );

      const resultHash = Buffer.alloc(32, 0);
      const apiResponseHash = Buffer.alloc(32, 0);

      try {
        await program.methods
          .recordExecutionV2(
            new BN(cycle),
            Array.from(resultHash),
            "QmFail000000000000000000000000000000000000000000000000",
            new BN(500),
            Array.from(apiResponseHash),
            "QmFail0000000000000000000000000000000000000000000000000"
          )
          .accounts({
            prover: authority.publicKey,
            taskState: taskPda,
            executionRecord: execRecord,
            escrow: escrowAta,
            systemProgram: SystemProgram.programId,
          } as any)
          .rpc();
        expect.fail("Should have thrown NotLeaseProver error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("NotLeaseProver");
      }
    });

    it("should execute second cycle and accumulate frozen", async () => {
      const taskPda = await taskPdaFor("p2-bid");
      const escrowAta = escrowFor(taskPda);

      const taskBefore = await program.account.taskState.fetch(taskPda);
      const cycle = taskBefore.executionsDone.toNumber();
      expect(cycle).to.equal(1);

      const cycleBuf = Buffer.alloc(8);
      cycleBuf.writeBigUInt64LE(BigInt(cycle));
      const [execRecord] = PublicKey.findProgramAddressSync(
        [Buffer.from("exec"), taskPda.toBuffer(), cycleBuf],
        program.programId
      );

      const resultHash = Buffer.alloc(32, 0);
      resultHash.write("res-v2-c1");
      const apiResponseHash = Buffer.alloc(32, 0);
      apiResponseHash.write("api-v2-c1");

      await program.methods
        .recordExecutionV2(
          new BN(cycle),
          Array.from(resultHash),
          "QmV2ResultCID10000000000000000000000000000000000000000",
          new BN(1000),
          Array.from(apiResponseHash),
          "QmV2ApiCID1000000000000000000000000000000000000000000"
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

      const taskAfter = await program.account.taskState.fetch(taskPda);
      expect(taskAfter.executionsDone.toNumber()).to.equal(2);
      expect(taskAfter.frozenAmount.toNumber()).to.equal(200_000); // 2 × max_fee_per_execution
    });
  });

  // =============================================
  // 4. release_frozen
  // =============================================
  describe("releaseFrozen", () => {
    it("should reject release before freeze window expires", async () => {
      const taskPda = await taskPdaFor("p2-bid");
      const escrowAta = escrowFor(taskPda);

      try {
        await program.methods
          .releaseFrozen()
          .accounts({
            caller: authority.publicKey,
            taskState: taskPda,
            escrow: escrowAta,
            proverTokenAccount,
            proverReputation: proverReputationPda,
            usdcMint,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .rpc();
        expect.fail("Should have thrown FreezeWindowNotExpired error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("FreezeWindowNotExpired");
      }
    });
  });

  // =============================================
  // 5. cancel_task_v2
  // =============================================
  describe("cancelTaskV2", () => {
    const CANCEL_SEED = "p2-cancel";

    it("should cancel V2 task and refund escrow", async () => {
      // Create a fresh task for cancellation
      const taskPda = await taskPdaFor(CANCEL_SEED);
      const escrowAta = escrowFor(taskPda);
      const taskHash = Buffer.alloc(32, 0);
      taskHash.write("cancel-hash");

      await program.methods
        .createTaskV2(
          Array.from(makeSeed(CANCEL_SEED)),
          { httpFetch: {} },
          "0 */12 * * *",
          Array.from(taskHash),
          PublicKey.default,
          new BN(50_000), // base_fee
          new BN(0),
          new BN(0),
          new BN(200_000),
          new BN(5),
          new BN(2_000_000), // 2 USDC deposit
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

      // Assign lease
      await program.methods
        .assignTaskLease(proverKeypair.publicKey, new BN(10))
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          proverProfile: proverProfilePda,
          proverReputation: proverReputationPda,
        } as any)
        .rpc();

      const escrowBefore = Number(
        (await getAccount(provider.connection, escrowAta)).amount
      );
      const walletBefore = Number(
        (await getAccount(provider.connection, authorityTokenAccount)).amount
      );

      // Cancel
      await program.methods
        .cancelTaskV2()
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          escrow: escrowAta,
          ownerTokenAccount: authorityTokenAccount,
          proverProfile: proverProfilePda,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        } as any)
        .rpc();

      const task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ cancelled: {} });

      const walletAfter = Number(
        (await getAccount(provider.connection, authorityTokenAccount)).amount
      );
      expect(walletAfter).to.equal(walletBefore + escrowBefore);
    });
  });

  // =============================================
  // 6. Full V2 flow
  // =============================================
  describe("full V2 flow", () => {
    it("should complete: Bidding → assign → execute → cancel", async () => {
      const seed = "p2-full-flow";
      const taskPda = await taskPdaFor(seed);
      const escrowAta = escrowFor(taskPda);
      const taskHash = Buffer.alloc(32, 0);
      taskHash.write("full-flow");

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
          new BN(10_000_000), // 10 USDC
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

      let task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ bidding: {} });

      // Step 2: Assign lease
      await program.methods
        .assignTaskLease(proverKeypair.publicKey, new BN(10))
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          proverProfile: proverProfilePda,
          proverReputation: proverReputationPda,
        } as any)
        .rpc();

      task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });

      // Step 3: Execute
      const cycleBuf = Buffer.alloc(8);
      cycleBuf.writeBigUInt64LE(BigInt(0));
      const [execRecord] = PublicKey.findProgramAddressSync(
        [Buffer.from("exec"), taskPda.toBuffer(), cycleBuf],
        program.programId
      );

      const resultHash = Buffer.alloc(32, 0);
      resultHash.write("flow-res-0");
      const apiResponseHash = Buffer.alloc(32, 0);
      apiResponseHash.write("flow-api-0");

      await program.methods
        .recordExecutionV2(
          new BN(0),
          Array.from(resultHash),
          "QmFlowResult000000000000000000000000000000000000000",
          new BN(500),
          Array.from(apiResponseHash),
          "QmFlowAPI000000000000000000000000000000000000000000"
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

      task = await program.account.taskState.fetch(taskPda);
      expect(task.executionsDone.toNumber()).to.equal(1);
      expect(task.frozenAmount.toNumber()).to.equal(100_000);

      // Step 4: Cancel
      await program.methods
        .cancelTaskV2()
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          escrow: escrowAta,
          ownerTokenAccount: authorityTokenAccount,
          proverProfile: proverProfilePda,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        } as any)
        .rpc();

      task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ cancelled: {} });
    });
  });
});
