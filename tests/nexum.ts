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
  getAssociatedTokenAddress,
} from "@solana/spl-token";
import { expect } from "chai";
import { Keypair, SystemProgram, PublicKey } from "@solana/web3.js";

// Unique suffix to avoid PDA collisions on devnet across test runs
const U = Date.now().toString(36).slice(-6);

// Helper: encode a string into a 32-byte buffer (right-padded with zeros)
function encodeUserSeed(seed: string): number[] {
  const buf = Buffer.alloc(32, 0);
  const encoded = Buffer.from(seed, "utf-8");
  encoded.copy(buf, 0, 0, Math.min(encoded.length, 32));
  return Array.from(buf);
}

// Helper: a dummy 32-byte task hash
function dummyHash(): number[] {
  return Array.from(Buffer.alloc(32, 42));
}

// Helper: a dummy 32-byte result hash
function resultHash(n: number): number[] {
  const buf = Buffer.alloc(32, 0);
  buf.writeUInt32LE(n, 0);
  return Array.from(buf);
}

describe("nexum", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.nexum as Program<Nexum>;
  const owner = provider.wallet;

  let usdcMint: PublicKey;
  let ownerTokenAccount: PublicKey;
  let proverKeypair: Keypair;
  let proverTokenAccount: PublicKey;

  // Tiered fee constants
  const BASE_FEE = new BN(500_000);           // 0.5 USDC
  const INCLUDED_TOKENS = new BN(1000);       // 1000 tokens included
  const TOKEN_RATE = new BN(200);             // 0.0002 USDC per token
  const MAX_FEE_PER_EXECUTION = new BN(2_000_000); // 2 USDC cap

  const INITIAL_DEPOSIT = new BN(10_000_000); // 10 USDC
  const MAX_EXECUTIONS = new BN(0); // unlimited by default

  // Dummy API response fingerprint
  const DUMMY_API_HASH = Array.from(Buffer.alloc(32, 77));
  const DUMMY_API_CID = "QmApiResponseCID";

  // ---------- Setup ----------

  before(async () => {
    // Wallet already has SOL on devnet — no airdrop needed

    // Create a mock USDC mint (6 decimals)
    usdcMint = await createMint(
      provider.connection,
      (owner as any).payer,
      owner.publicKey,
      owner.publicKey,
      6
    );

    // Create owner's token account and mint USDC
    ownerTokenAccount = await createAccount(
      provider.connection,
      (owner as any).payer,
      usdcMint,
      owner.publicKey
    );

    await mintTo(
      provider.connection,
      (owner as any).payer,
      usdcMint,
      ownerTokenAccount,
      owner.publicKey,
      1_000_000_000 // 1000 USDC
    );

    // Create a prover keypair and transfer SOL from owner
    proverKeypair = Keypair.generate();
    const transferIx = anchor.web3.SystemProgram.transfer({
      fromPubkey: owner.publicKey,
      toPubkey: proverKeypair.publicKey,
      lamports: 2 * anchor.web3.LAMPORTS_PER_SOL,
    });
    const tx = new anchor.web3.Transaction().add(transferIx);
    await provider.sendAndConfirm(tx, []);

    // Create prover's token account
    proverTokenAccount = await createAccount(
      provider.connection,
      proverKeypair,
      usdcMint,
      proverKeypair.publicKey
    );
  });

  // Helper: create a task and return its PDA
  async function createTaskHelper(
    seed: string,
    opts?: {
      baseFee?: BN;
      includedTokens?: BN;
      tokenRate?: BN;
      maxFeePerExecution?: BN;
      maxExecutions?: BN;
      deposit?: BN;
      prover?: PublicKey;
    }
  ): Promise<PublicKey> {
    const userSeed = encodeUserSeed(seed);
    const baseFee = opts?.baseFee ?? BASE_FEE;
    const includedTokens = opts?.includedTokens ?? INCLUDED_TOKENS;
    const tokenRate = opts?.tokenRate ?? TOKEN_RATE;
    const maxFee = opts?.maxFeePerExecution ?? MAX_FEE_PER_EXECUTION;
    const maxExec = opts?.maxExecutions ?? MAX_EXECUTIONS;
    const deposit = opts?.deposit ?? INITIAL_DEPOSIT;
    const prov = opts?.prover ?? proverKeypair.publicKey;

    const [taskPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("task"),
        owner.publicKey.toBuffer(),
        Buffer.from(userSeed),
      ],
      program.programId
    );

    const escrowAta = await getAssociatedTokenAddress(
      usdcMint,
      taskPda,
      true // allowOwnerOffCurve — PDA is off-curve
    );

    await program.methods
      .createTask(
        userSeed as any,
        { llmAnalysis: {} } as any,
        "0 * * * *",
        dummyHash() as any,
        prov,
        baseFee,
        includedTokens,
        tokenRate,
        maxFee,
        maxExec,
        deposit
      )
      .accounts({
        owner: owner.publicKey,
        taskState: taskPda,
        escrow: escrowAta,
        ownerTokenAccount,
        usdcMint,
        rent: anchor.web3.SYSVAR_RENT_PUBKEY,
        systemProgram: SystemProgram.programId,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
      } as any)
      .rpc();

    return taskPda;
  }

  // =============================================
  // 1. create_task tests
  // =============================================
  describe("create_task", () => {
    it("should create a task and verify TaskState fields", async () => {
      const seed = `test-create-1-${U}`;
      const userSeed = encodeUserSeed(seed);

      const [taskPda] = PublicKey.findProgramAddressSync(
        [
          Buffer.from("task"),
          owner.publicKey.toBuffer(),
          Buffer.from(userSeed),
        ],
        program.programId
      );

      const escrowAta = await getAssociatedTokenAddress(
        usdcMint,
        taskPda,
        true
      );

      await program.methods
        .createTask(
          userSeed as any,
          { llmAnalysis: {} } as any,
          "0 * * * *",
          dummyHash() as any,
          proverKeypair.publicKey,
          BASE_FEE,
          INCLUDED_TOKENS,
          TOKEN_RATE,
          MAX_FEE_PER_EXECUTION,
          MAX_EXECUTIONS,
          INITIAL_DEPOSIT
        )
        .accounts({
          owner: owner.publicKey,
          taskState: taskPda,
          escrow: escrowAta,
          ownerTokenAccount,
          usdcMint,
          rent: anchor.web3.SYSVAR_RENT_PUBKEY,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
        } as any)
        .rpc();

      // Fetch and verify TaskState
      const taskState = await program.account.taskState.fetch(taskPda);
      expect(taskState.owner.toBase58()).to.equal(owner.publicKey.toBase58());
      expect(taskState.prover.toBase58()).to.equal(
        proverKeypair.publicKey.toBase58()
      );
      expect(Buffer.from(taskState.userSeed).equals(Buffer.from(userSeed))).to
        .be.true;
      expect(taskState.schedule).to.equal("0 * * * *");
      expect(taskState.baseFee.toNumber()).to.equal(BASE_FEE.toNumber());
      expect(taskState.includedTokens.toNumber()).to.equal(INCLUDED_TOKENS.toNumber());
      expect(taskState.tokenRate.toNumber()).to.equal(TOKEN_RATE.toNumber());
      expect(taskState.maxFeePerExecution.toNumber()).to.equal(MAX_FEE_PER_EXECUTION.toNumber());
      expect(taskState.maxExecutions.toNumber()).to.equal(0);
      expect(taskState.executionsDone.toNumber()).to.equal(0);
      expect(JSON.stringify(taskState.status)).to.equal(
        JSON.stringify({ active: {} })
      );
      expect(taskState.escrow.toBase58()).to.equal(escrowAta.toBase58());
      expect(taskState.createdAt.toNumber()).to.be.greaterThan(0);
    });

    it("should create escrow ATA and receive initial_deposit", async () => {
      const seed = `test-escrow-1-${U}`;
      const taskPda = await createTaskHelper(seed);

      const taskState = await program.account.taskState.fetch(taskPda);
      const escrowInfo = await getAccount(
        provider.connection,
        taskState.escrow
      );

      expect(Number(escrowInfo.amount)).to.equal(INITIAL_DEPOSIT.toNumber());
      expect(escrowInfo.mint.toBase58()).to.equal(usdcMint.toBase58());
      expect(escrowInfo.owner.toBase58()).to.equal(taskPda.toBase58());
    });

    it("should reject fee = 0 (InvalidFee)", async () => {
      const seed = `test-invalid-fee-${U}`;
      const userSeed = encodeUserSeed(seed);

      const [taskPda] = PublicKey.findProgramAddressSync(
        [
          Buffer.from("task"),
          owner.publicKey.toBuffer(),
          Buffer.from(userSeed),
        ],
        program.programId
      );

      const escrowAta = await getAssociatedTokenAddress(
        usdcMint,
        taskPda,
        true
      );

      try {
        await program.methods
          .createTask(
            userSeed as any,
            { llmAnalysis: {} } as any,
            "0 * * * *",
            dummyHash() as any,
            proverKeypair.publicKey,
            new BN(0), // base_fee = 0 → InvalidFee
            INCLUDED_TOKENS,
            TOKEN_RATE,
            MAX_FEE_PER_EXECUTION,
            MAX_EXECUTIONS,
            INITIAL_DEPOSIT
          )
          .accounts({
            owner: owner.publicKey,
            taskState: taskPda,
            escrow: escrowAta,
            ownerTokenAccount,
            usdcMint,
            rent: anchor.web3.SYSVAR_RENT_PUBKEY,
            systemProgram: SystemProgram.programId,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
            associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
          } as any)
          .rpc();
        expect.fail("Should have thrown InvalidFee error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("InvalidFee");
      }
    });

    it("should allow deposit = 0 (no initial deposit)", async () => {
      const seed = `test-zero-dep-${U}`;
      const userSeed = encodeUserSeed(seed);

      const [taskPda] = PublicKey.findProgramAddressSync(
        [
          Buffer.from("task"),
          owner.publicKey.toBuffer(),
          Buffer.from(userSeed),
        ],
        program.programId
      );

      const escrowAta = await getAssociatedTokenAddress(
        usdcMint,
        taskPda,
        true
      );

      await program.methods
        .createTask(
          userSeed as any,
          { llmAnalysis: {} } as any,
          "0 * * * *",
          dummyHash() as any,
          proverKeypair.publicKey,
          BASE_FEE,
          INCLUDED_TOKENS,
          TOKEN_RATE,
          MAX_FEE_PER_EXECUTION,
          MAX_EXECUTIONS,
          new BN(0) // deposit = 0 — now allowed
        )
        .accounts({
          owner: owner.publicKey,
          taskState: taskPda,
          escrow: escrowAta,
          ownerTokenAccount,
          usdcMint,
          rent: anchor.web3.SYSVAR_RENT_PUBKEY,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
        } as any)
        .rpc();

      // Verify escrow balance is 0
      const escrowAccount = await getAccount(provider.connection, escrowAta);
      expect(Number(escrowAccount.amount)).to.equal(0);

      // Verify task state is active
      const taskState = await program.account.taskState.fetch(taskPda);
      expect(Object.keys(taskState.status)[0]).to.equal("active");
    });
  });

  // =============================================
  // 2. record_execution tests
  // =============================================
  describe("record_execution", () => {
    it("should record an execution and verify ExecutionRecord fields", async () => {
      const seed = `test-exec-1-${U}`;
      const taskPda = await createTaskHelper(seed, {
        maxExecutions: new BN(0),
      });

      const taskStateBefore = await program.account.taskState.fetch(taskPda);
      const escrowBefore = await getAccount(
        provider.connection,
        taskStateBefore.escrow
      );

      // Derive execution record PDA (cycle = executions_done = 0)
      const cycle = new BN(0);
      const [execPda] = PublicKey.findProgramAddressSync(
        [
          Buffer.from("exec"),
          taskPda.toBuffer(),
          cycle.toArrayLike(Buffer, "le", 8),
        ],
        program.programId
      );

      const rh = resultHash(1);

      await program.methods
        .recordExecution(cycle, rh as any, "QmTestCID123", new BN(500), DUMMY_API_HASH as any, DUMMY_API_CID)
        .accounts({
          prover: proverKeypair.publicKey,
          taskState: taskPda,
          executionRecord: execPda,
          escrow: taskStateBefore.escrow,
          proverTokenAccount,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([proverKeypair])
        .rpc();

      // Verify ExecutionRecord
      const execRecord = await program.account.executionRecord.fetch(execPda);
      expect(execRecord.task.toBase58()).to.equal(taskPda.toBase58());
      expect(execRecord.cycle.toNumber()).to.equal(0);
      expect(execRecord.prover.toBase58()).to.equal(
        proverKeypair.publicKey.toBase58()
      );
      expect(Buffer.from(execRecord.resultHash).equals(Buffer.from(rh))).to.be
        .true;
      expect(execRecord.resultCid).to.equal("QmTestCID123");
      expect(execRecord.feePaid.toNumber()).to.equal(BASE_FEE.toNumber());
      expect(execRecord.tokensUsed.toNumber()).to.equal(500);
      expect(Buffer.from(execRecord.apiResponseHash).equals(Buffer.from(DUMMY_API_HASH))).to.be.true;
      expect(execRecord.apiResponseCid).to.equal(DUMMY_API_CID);
      expect(execRecord.executedAt.toNumber()).to.be.greaterThan(0);

      // Verify fee transferred from escrow to prover
      const escrowAfter = await getAccount(
        provider.connection,
        taskStateBefore.escrow
      );
      expect(Number(escrowAfter.amount)).to.equal(
        Number(escrowBefore.amount) - BASE_FEE.toNumber()
      );

      const proverAcct = await getAccount(
        provider.connection,
        proverTokenAccount
      );
      expect(Number(proverAcct.amount)).to.be.greaterThanOrEqual(
        BASE_FEE.toNumber()
      );

      // Verify executions_done increased
      const taskStateAfter = await program.account.taskState.fetch(taskPda);
      expect(taskStateAfter.executionsDone.toNumber()).to.equal(1);
    });

    it("should auto-Exhaust after max_executions reached", async () => {
      const seed = `test-exhaust-1-${U}`;
      const taskPda = await createTaskHelper(seed, {
        maxExecutions: new BN(3),
        deposit: new BN(30_000_000), // enough for 3 executions
      });

      const taskState = await program.account.taskState.fetch(taskPda);
      const escrowAddr = taskState.escrow;

      // Execute 3 times
      for (let i = 0; i < 3; i++) {
        const cycle = new BN(i);
        const [execPda] = PublicKey.findProgramAddressSync(
          [
            Buffer.from("exec"),
            taskPda.toBuffer(),
            cycle.toArrayLike(Buffer, "le", 8),
          ],
          program.programId
        );

        await program.methods
          .recordExecution(cycle, resultHash(100 + i) as any, `CID-${i}`, new BN(200), DUMMY_API_HASH as any, DUMMY_API_CID)
          .accounts({
            prover: proverKeypair.publicKey,
            taskState: taskPda,
            executionRecord: execPda,
            escrow: escrowAddr,
            proverTokenAccount,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          } as any)
          .signers([proverKeypair])
          .rpc();
      }

      // Verify status = Exhausted
      const taskStateAfter = await program.account.taskState.fetch(taskPda);
      expect(JSON.stringify(taskStateAfter.status)).to.equal(
        JSON.stringify({ exhausted: {} })
      );
      expect(taskStateAfter.executionsDone.toNumber()).to.equal(3);
    });

    it("should reject non-prover calling recordExecution", async () => {
      const seed = `test-not-prover-${U}`;
      const taskPda = await createTaskHelper(seed);

      const taskState = await program.account.taskState.fetch(taskPda);
      const escrowAddr = taskState.escrow;

      const cycle = new BN(0);
      const [execPda] = PublicKey.findProgramAddressSync(
        [
          Buffer.from("exec"),
          taskPda.toBuffer(),
          cycle.toArrayLike(Buffer, "le", 8),
        ],
        program.programId
      );

      // Use owner as the "prover" signer — they are NOT the assigned prover.
      // Reuse ownerTokenAccount (already set up in before hook) as the destination.
      try {
        await program.methods
          .recordExecution(cycle, resultHash(999) as any, "QmFakeCID", new BN(100), DUMMY_API_HASH as any, DUMMY_API_CID)
          .accounts({
            prover: owner.publicKey,
            taskState: taskPda,
            executionRecord: execPda,
            escrow: escrowAddr,
            proverTokenAccount: ownerTokenAccount,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          } as any)
          .rpc();
        expect.fail("Should have thrown NotProver error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("NotProver");
      }
    });
  });

  // =============================================
  // 3. set_status tests
  // =============================================
  describe("set_status", () => {
    it("should transition Active -> Paused", async () => {
      const seed = `test-status-1-${U}`;
      const taskPda = await createTaskHelper(seed);

      await program.methods
        .setStatus({ paused: {} } as any)
        .accounts({
          owner: owner.publicKey,
          taskState: taskPda,
        } as any)
        .rpc();

      const taskState = await program.account.taskState.fetch(taskPda);
      expect(JSON.stringify(taskState.status)).to.equal(
        JSON.stringify({ paused: {} })
      );
    });

    it("should transition Paused -> Active", async () => {
      const seed = `test-status-2-${U}`;
      const taskPda = await createTaskHelper(seed);

      // First pause
      await program.methods
        .setStatus({ paused: {} } as any)
        .accounts({
          owner: owner.publicKey,
          taskState: taskPda,
        } as any)
        .rpc();

      // Then reactivate
      await program.methods
        .setStatus({ active: {} } as any)
        .accounts({
          owner: owner.publicKey,
          taskState: taskPda,
        } as any)
        .rpc();

      const taskState = await program.account.taskState.fetch(taskPda);
      expect(JSON.stringify(taskState.status)).to.equal(
        JSON.stringify({ active: {} })
      );
    });

    it("should reject Active -> Active (InvalidStatusTransition)", async () => {
      const seed = `test-status-3-${U}`;
      const taskPda = await createTaskHelper(seed);

      try {
        await program.methods
          .setStatus({ active: {} } as any)
          .accounts({
            owner: owner.publicKey,
            taskState: taskPda,
          } as any)
          .rpc();
        expect.fail("Should have thrown InvalidStatusTransition error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal(
          "InvalidStatusTransition"
        );
      }
    });
  });

  // =============================================
  // 4. top_up tests
  // =============================================
  describe("top_up", () => {
    it("should top up escrow balance", async () => {
      const seed = `test-topup-1-${U}`;
      const taskPda = await createTaskHelper(seed);

      const taskState = await program.account.taskState.fetch(taskPda);
      const escrowBefore = await getAccount(
        provider.connection,
        taskState.escrow
      );
      const balanceBefore = Number(escrowBefore.amount);

      const topUpAmount = new BN(5_000_000); // 5 USDC

      await program.methods
        .topUp(topUpAmount)
        .accounts({
          owner: owner.publicKey,
          taskState: taskPda,
          escrow: taskState.escrow,
          ownerTokenAccount,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      const escrowAfter = await getAccount(
        provider.connection,
        taskState.escrow
      );
      expect(Number(escrowAfter.amount)).to.equal(
        balanceBefore + topUpAmount.toNumber()
      );
    });

    it("should reject top_up with amount = 0", async () => {
      const seed = `test-topup-2-${U}`;
      const taskPda = await createTaskHelper(seed);

      const taskState = await program.account.taskState.fetch(taskPda);

      try {
        await program.methods
          .topUp(new BN(0))
          .accounts({
            owner: owner.publicKey,
            taskState: taskPda,
            escrow: taskState.escrow,
            ownerTokenAccount,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .rpc();
        expect.fail("Should have thrown InvalidDeposit error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("InvalidDeposit");
      }
    });
  });

  // =============================================
  // 5. cancel_and_refund tests
  // =============================================
  describe("cancel_and_refund", () => {
    it("should cancel task and refund escrow to owner", async () => {
      const seed = `test-cancel-1-${U}`;
      const taskPda = await createTaskHelper(seed);

      const taskState = await program.account.taskState.fetch(taskPda);
      const escrowAddr = taskState.escrow;

      const escrowBefore = await getAccount(provider.connection, escrowAddr);
      const escrowBalance = Number(escrowBefore.amount);
      expect(escrowBalance).to.be.greaterThan(0);

      const ownerBalanceBefore = Number(
        (await getAccount(provider.connection, ownerTokenAccount)).amount
      );

      await program.methods
        .cancelAndRefund()
        .accounts({
          owner: owner.publicKey,
          taskState: taskPda,
          escrow: escrowAddr,
          ownerTokenAccount,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .rpc();

      // Verify status = Cancelled
      const taskStateAfter = await program.account.taskState.fetch(taskPda);
      expect(JSON.stringify(taskStateAfter.status)).to.equal(
        JSON.stringify({ cancelled: {} })
      );

      // Verify escrow balance = 0
      const escrowAfter = await getAccount(provider.connection, escrowAddr);
      expect(Number(escrowAfter.amount)).to.equal(0);

      // Verify owner received refund
      const ownerBalanceAfter = Number(
        (await getAccount(provider.connection, ownerTokenAccount)).amount
      );
      expect(ownerBalanceAfter).to.equal(ownerBalanceBefore + escrowBalance);
    });
  });
});
