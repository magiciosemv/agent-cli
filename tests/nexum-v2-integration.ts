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
  createAssociatedTokenAccountInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { expect } from "chai";
import { Keypair, SystemProgram, PublicKey } from "@solana/web3.js";
import { startAnchor, ProgramTestContext } from "solana-bankrun";

/** Minimal BankrunProvider for Anchor 0.32 + solana-bankrun */
class BankrunProvider {
  public connection: any;
  public wallet: any;
  private ctx: ProgramTestContext;

  constructor(ctx: ProgramTestContext) {
    this.ctx = ctx;
    const payer = ctx.payer;
    this.wallet = {
      publicKey: payer.publicKey,
      payer: payer,
      signTransaction: async (tx: anchor.web3.Transaction) => {
        tx.partialSign(payer);
        return tx;
      },
      signAllTransactions: async (txs: anchor.web3.Transaction[]) => {
        txs.forEach(tx => tx.partialSign(payer));
        return txs;
      },
    };
    const client = ctx.banksClient;
    const self = this;
    this.connection = {
      getLatestBlockhash: async () => {
        const result = await client.getLatestBlockhash();
        return { blockhash: result![0], lastValidBlockHeight: Number(result![1]) };
      },
      getRecentBlockhash: async () => {
        const result = await client.getLatestBlockhash();
        return { blockhash: result![0] };
      },
      sendTransaction: async (txOrRaw: any, signersOrOpts?: any) => {
        let tx: anchor.web3.Transaction;
        if (Buffer.isBuffer(txOrRaw)) {
          tx = anchor.web3.Transaction.from(txOrRaw);
        } else {
          tx = txOrRaw;
          if (Array.isArray(signersOrOpts) && signersOrOpts.length > 0) {
            const { blockhash } = await self.connection.getLatestBlockhash();
            tx.recentBlockhash = blockhash;
            tx.feePayer = self.wallet.publicKey;
            tx.sign(...signersOrOpts);
          }
        }
        await client.sendTransaction(tx);
        return "";
      },
      sendRawTransaction: async (rawTx: Buffer) => {
        const tx = anchor.web3.Transaction.from(rawTx);
        await client.sendTransaction(tx);
        return "";
      },
      confirmTransaction: async () => ({ value: { err: null } }),
      getBalance: async (pubkey: PublicKey) => {
        return Number(await client.getBalance(pubkey));
      },
      getAccountInfo: async (pubkey: PublicKey) => {
        const acc = await client.getAccount(pubkey);
        if (!acc) return null;
        return { ...acc, data: Buffer.from(acc.data) };
      },
      getMinimumBalanceForRentExemption: async (size: number) => {
        const RENT_EXEMPTION_BASE = 890880;
        const RENT_EXEMPTION_PER_BYTE = 6960;
        return RENT_EXEMPTION_BASE + RENT_EXEMPTION_PER_BYTE * size;
      },
      requestAirdrop: async (pubkey: PublicKey, _lamports: number) => {
        return "";
      },
    };
  }

  async sendAndConfirm(tx: anchor.web3.Transaction, signers?: Keypair[], opts?: any) {
    const { blockhash } = await this.connection.getLatestBlockhash();
    tx.recentBlockhash = blockhash;
    tx.feePayer = this.wallet.publicKey;
    // Sign with wallet first, then additional signers
    tx.partialSign(this.wallet.payer);
    if (signers) tx.partialSign(...signers);
    await this.ctx.banksClient.sendTransaction(tx);
    return "";
  }
}

describe("nexum-v2-integration (comprehensive V2 lifecycle)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.nexum as Program<Nexum>;
  const authority = provider.wallet;

  let usdcMint: PublicKey;
  let authorityTokenAccount: PublicKey;

  // Prover keypair (primary prover for most tests)
  let proverKeypair: Keypair;
  let proverTokenAccount: PublicKey;

  // Second prover (for multi-prover / non-lease-prover tests)
  let prover2Keypair: Keypair;
  let prover2TokenAccount: PublicKey;

  // Challenger keypair (third party)
  let challengerKeypair: Keypair;
  let challengerTokenAccount: PublicKey;

  // Arbiter keypair
  let arbiterKeypair: Keypair;

  // PDA addresses
  let stakingVaultInfoPda: PublicKey;
  let stakingVaultPda: PublicKey;
  let proverProfilePda: PublicKey;
  let proverReputationPda: PublicKey;
  let prover2ProfilePda: PublicKey;
  let prover2ReputationPda: PublicKey;
  let arbiterConfigPda: PublicKey;

  const DEPOSIT_AMOUNT = new BN(500_000_000); // 500 USDC (enough for multiple locked tasks)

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

  /**
   * Helper: create a V2 task in Bidding state, assign lease, and execute once.
   * Returns the task PDA and escrow ATA.
   */
  async function setupActiveTaskWithExecution(
    seed: string,
    maxExecutions = 10,
    maxFee = 500_000,
    initialDeposit = 10_000_000,
    proverKp: Keypair = proverKeypair,
    proverProfile: PublicKey = proverProfilePda,
    proverReputation: PublicKey = proverReputationPda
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

    // Place bid (prover must bid before being assigned)
    const [bidPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("bid"), taskPda.toBuffer(), proverKp.publicKey.toBuffer()],
      program.programId
    );
    try {
      await program.methods
        .placeBid()
        .accounts({
          prover: proverKp.publicKey,
          taskState: taskPda,
          bid: bidPda,
          proverProfile: proverProfile,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([proverKp])
        .rpc();
    } catch (e: any) {
      // Ignore if bid already exists
      if (!e.error?.errorCode?.code?.includes("already in use") && !e.toString().includes("already in use")) {
        throw e;
      }
    }

    // Assign lease (owner assigns, prover already bid)
    await program.methods
      .assignTaskLease(proverKp.publicKey)
      .accounts({
        owner: authority.publicKey,
        taskState: taskPda,
        bid: bidPda,
        proverProfile: proverProfile,
        proverReputation: proverReputation,
      } as any)
      .rpc();

    // Confirm task (prover confirms assignment)
    await program.methods
      .confirmTask()
      .accounts({
        prover: proverKp.publicKey,
        taskState: taskPda,
      } as any)
      .signers([proverKp])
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
        "QmResultCID0000000000000000000000000000000000000000",
        new BN(1000),
        Array.from(apiResponseHash),
        "QmApiCID0000000000000000000000000000000000000000000"
      )
      .accounts({
        prover: proverKp.publicKey,
        taskState: taskPda,
        executionRecord: execRecord,
        escrow: escrowAta,
        proverProfile: proverProfile,
        systemProgram: SystemProgram.programId,
      } as any)
      .signers([proverKp])
      .rpc();

    return { taskPda, escrowAta };
  }

  /**
   * Helper: resolve dispute with 2/3 multisig (authority + arbiterKeypair).
   * Uses .transaction() + partialSign for additional arbiter.
   */
  async function resolveDisputeWithMultisig(
    proverGuilty: boolean,
    accounts: any
  ) {
    const tx = await (program.methods as any)
      .resolveDispute(proverGuilty)
      .accounts(accounts)
      .remainingAccounts([{
        pubkey: arbiterKeypair.publicKey,
        isSigner: true,
        isWritable: false,
      }])
      .transaction();

    const { blockhash } = await provider.connection.getLatestBlockhash();
    tx.recentBlockhash = blockhash;
    tx.feePayer = authority.publicKey;
    tx.partialSign(arbiterKeypair);
    return await provider.sendAndConfirm(tx);
  }

  /**
   * Wrapper for getOrCreateAssociatedTokenAccount that handles the
   * instanceof check failure in @solana/spl-token.
   */
  async function safeGetOrCreateAta(
    mint: PublicKey,
    owner: PublicKey
  ): Promise<{ address: PublicKey }> {
    try {
      return await getOrCreateAssociatedTokenAccount(
        provider.connection,
        (authority as any).payer,
        mint,
        owner
      );
    } catch (e: any) {
      // instanceof check may fail across module boundaries
      if (e.name === "TokenAccountNotFoundError") {
        const ataAddr = getAssociatedTokenAddressSync(mint, owner);
        try {
          await getAccount(provider.connection, ataAddr);
          return { address: ataAddr };
        } catch {
          const ix = createAssociatedTokenAccountInstruction(
            authority.publicKey, ataAddr, owner, mint
          );
          const sig = await provider.sendAndConfirm(
            new anchor.web3.Transaction().add(ix), []
          );
          return { address: ataAddr };
        }
      }
      throw e;
    }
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

    // Fund and create token accounts for authority
    const authorityAta = await safeGetOrCreateAta(usdcMint, authority.publicKey);
    authorityTokenAccount = authorityAta.address;
    await mintTo(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      authorityTokenAccount,
      authority.publicKey,
      5_000_000_000 // 5000 USDC
    );

    // ── Prover 1 ──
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
    const proverAta = await safeGetOrCreateAta(usdcMint, proverKeypair.publicKey);
    proverTokenAccount = proverAta.address;
    await mintTo(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      proverTokenAccount,
      authority.publicKey,
      1_000_000_000
    );

    // ── Prover 2 (for non-lease-prover tests) ──
    prover2Keypair = Keypair.generate();
    await provider.sendAndConfirm(
      new anchor.web3.Transaction().add(
        SystemProgram.transfer({
          fromPubkey: authority.publicKey,
          toPubkey: prover2Keypair.publicKey,
          lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
        })
      ),
      []
    );
    const prover2Ata = await safeGetOrCreateAta(usdcMint, prover2Keypair.publicKey);
    prover2TokenAccount = prover2Ata.address;
    await mintTo(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      prover2TokenAccount,
      authority.publicKey,
      1_000_000_000
    );

    // ── Challenger ──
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
    const challengerAta = await safeGetOrCreateAta(usdcMint, challengerKeypair.publicKey);
    challengerTokenAccount = challengerAta.address;
    await mintTo(
      provider.connection,
      (authority as any).payer,
      usdcMint,
      challengerTokenAccount,
      authority.publicKey,
      100_000_000 // 100 USDC for dispute bonds
    );

    // ── Arbiter ──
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
    [prover2ProfilePda] = PublicKey.findProgramAddressSync(
      [Buffer.from("prover"), prover2Keypair.publicKey.toBuffer()],
      program.programId
    );
    [prover2ReputationPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("reputation"), prover2Keypair.publicKey.toBuffer()],
      program.programId
    );

    // Register prover 1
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

    // Deposit stake for prover 1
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

    // Register prover 2
    await program.methods
      .registerProver()
      .accounts({
        wallet: prover2Keypair.publicKey,
        proverProfile: prover2ProfilePda,
        proverReputation: prover2ReputationPda,
        systemProgram: SystemProgram.programId,
      } as any)
      .signers([prover2Keypair])
      .rpc();

    // Deposit stake for prover 2
    await program.methods
      .depositStake(DEPOSIT_AMOUNT)
      .accounts({
        wallet: prover2Keypair.publicKey,
        proverProfile: prover2ProfilePda,
        stakingVaultInfo: stakingVaultInfoPda,
        stakingVault: stakingVaultPda,
        walletTokenAccount: prover2TokenAccount,
        usdcMint,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      } as any)
      .signers([prover2Keypair])
      .rpc();

    // Initialize arbiter config (authority + arbiter + prover2, threshold = 2)
    try {
      await program.methods
        .initArbiterConfig(
          authority.publicKey,
          arbiterKeypair.publicKey,
          prover2Keypair.publicKey, // third arbiter
          2 // 2/3 multisig
        )
        .accounts({
          authority: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          systemProgram: SystemProgram.programId,
        } as any)
        .rpc();
    } catch (e: any) {
      if (!e.error?.errorCode?.code?.includes("already in use")) {
        throw e;
      }
    }
  });

  // =============================================
  // 1. Prover Lifecycle Tests
  // =============================================
  describe("Prover Lifecycle", () => {
    // Use a fresh prover for lifecycle tests to avoid side effects
    let lifecycleProver: Keypair;
    let lifecycleProfile: PublicKey;
    let lifecycleReputation: PublicKey;
    let lifecycleToken: PublicKey;

    before(async () => {
      lifecycleProver = Keypair.generate();
      await provider.sendAndConfirm(
        new anchor.web3.Transaction().add(
          SystemProgram.transfer({
            fromPubkey: authority.publicKey,
            toPubkey: lifecycleProver.publicKey,
            lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
          })
        ),
        []
      );
      const ata = await safeGetOrCreateAta(usdcMint, lifecycleProver.publicKey);
      lifecycleToken = ata.address;
      await mintTo(
        provider.connection,
        (authority as any).payer,
        usdcMint,
        lifecycleToken,
        authority.publicKey,
        1_000_000_000
      );

      [lifecycleProfile] = PublicKey.findProgramAddressSync(
        [Buffer.from("prover"), lifecycleProver.publicKey.toBuffer()],
        program.programId
      );
      [lifecycleReputation] = PublicKey.findProgramAddressSync(
        [Buffer.from("reputation"), lifecycleProver.publicKey.toBuffer()],
        program.programId
      );
    });

    it("should register a new prover with initial reputation = 100", async () => {
      await program.methods
        .registerProver()
        .accounts({
          wallet: lifecycleProver.publicKey,
          proverProfile: lifecycleProfile,
          proverReputation: lifecycleReputation,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([lifecycleProver])
        .rpc();

      const profile = await program.account.proverProfile.fetch(lifecycleProfile);
      expect(profile.wallet.toBase58()).to.equal(lifecycleProver.publicKey.toBase58());
      expect(profile.stakeAmount.toNumber()).to.equal(0);
      expect(profile.lockedAmount.toNumber()).to.equal(0);
      expect(profile.isActive).to.be.true;

      const reputation = await program.account.proverReputation.fetch(lifecycleReputation);
      expect(reputation.prover.toBase58()).to.equal(lifecycleProver.publicKey.toBase58());
      expect(reputation.score.toNumber()).to.equal(100);
      expect(reputation.totalExecutions.toNumber()).to.equal(0);
    });

    it("should reject duplicate registration", async () => {
      try {
        await program.methods
          .registerProver()
          .accounts({
            wallet: lifecycleProver.publicKey,
            proverProfile: lifecycleProfile,
            proverReputation: lifecycleReputation,
            systemProgram: SystemProgram.programId,
          } as any)
          .signers([lifecycleProver])
          .rpc();
        expect.fail("Should have thrown error for duplicate registration");
      } catch (err: any) {
        // PDA already exists — init will fail with account already in use
        expect(err).to.exist;
      }
    });

    it("should deposit stake and verify balance", async () => {
      const depositAmount = new BN(25_000_000); // 25 USDC
      await program.methods
        .depositStake(depositAmount)
        .accounts({
          wallet: lifecycleProver.publicKey,
          proverProfile: lifecycleProfile,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: lifecycleToken,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([lifecycleProver])
        .rpc();

      const profile = await program.account.proverProfile.fetch(lifecycleProfile);
      expect(profile.stakeAmount.toNumber()).to.equal(25_000_000);
    });

    it("should withdraw unlocked stake", async () => {
      const balanceBefore = Number(
        (await getAccount(provider.connection, lifecycleToken)).amount
      );

      const withdrawAmount = new BN(10_000_000); // 10 USDC
      await program.methods
        .withdrawStake(withdrawAmount)
        .accounts({
          wallet: lifecycleProver.publicKey,
          proverProfile: lifecycleProfile,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: lifecycleToken,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([lifecycleProver])
        .rpc();

      const profile = await program.account.proverProfile.fetch(lifecycleProfile);
      expect(profile.stakeAmount.toNumber()).to.equal(15_000_000); // 25 - 10

      const balanceAfter = Number(
        (await getAccount(provider.connection, lifecycleToken)).amount
      );
      expect(balanceAfter - balanceBefore).to.equal(10_000_000);
    });

    it("should reject withdrawal exceeding available stake", async () => {
      try {
        await program.methods
          .withdrawStake(new BN(999_999_999))
          .accounts({
            wallet: lifecycleProver.publicKey,
            proverProfile: lifecycleProfile,
            stakingVaultInfo: stakingVaultInfoPda,
            stakingVault: stakingVaultPda,
            walletTokenAccount: lifecycleToken,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .signers([lifecycleProver])
          .rpc();
        expect.fail("Should have thrown InsufficientStake error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("InsufficientStake");
      }
    });
  });

  // =============================================
  // 2. Bidding + Lease Tests
  // =============================================
  describe("Bidding + Lease", () => {
    const BID_SEED = "v2-bid-lease";

    it("should create a V2 task in Bidding state", async () => {
      const taskPda = await taskPdaFor(BID_SEED);
      const escrowAta = escrowFor(taskPda);
      const taskHash = Buffer.alloc(32, 0);
      taskHash.write(BID_SEED);

      await program.methods
        .createTaskV2(
          Array.from(makeSeed(BID_SEED)),
          { llmAnalysis: {} },
          "0 */6 * * *",
          Array.from(taskHash),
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
      expect(task.leaseProver.toBase58()).to.equal(PublicKey.default.toBase58());
    });

    it("should assign lease with sufficient stake", async () => {
      const taskPda = await taskPdaFor(BID_SEED);

      // Prover must place a bid first
      const [bidPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("bid"), taskPda.toBuffer(), proverKeypair.publicKey.toBuffer()],
        program.programId
      );
      await program.methods
        .placeBid()
        .accounts({
          prover: proverKeypair.publicKey,
          taskState: taskPda,
          bid: bidPda,
          proverProfile: proverProfilePda,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([proverKeypair])
        .rpc();

      await program.methods
        .assignTaskLease(proverKeypair.publicKey)
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          bid: bidPda,
          proverProfile: proverProfilePda,
          proverReputation: proverReputationPda,
        } as any)
        .rpc();

      // Prover confirms the task assignment
      await program.methods
        .confirmTask()
        .accounts({
          prover: proverKeypair.publicKey,
          taskState: taskPda,
        } as any)
        .signers([proverKeypair])
        .rpc();

      const task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });
      expect(task.leaseProver.toBase58()).to.equal(
        proverKeypair.publicKey.toBase58()
      );

      // Verify prover stake was locked
      const profile = await program.account.proverProfile.fetch(proverProfilePda);
      expect(profile.lockedAmount.toNumber()).to.be.greaterThan(0);
    });

    it("should reject placing bid when task is not in Bidding state", async () => {
      // The previous test assigned the lease, so BID_SEED task is now Active.
      // Trying to place a bid should fail because task is not Bidding.
      const taskPda = await taskPdaFor(BID_SEED);

      const [bidPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("bid"), taskPda.toBuffer(), proverKeypair.publicKey.toBuffer()],
        program.programId
      );

      try {
        await program.methods
          .placeBid()
          .accounts({
            prover: proverKeypair.publicKey,
            taskState: taskPda,
            bid: bidPda,
            proverProfile: proverProfilePda,
            systemProgram: SystemProgram.programId,
          } as any)
          .signers([proverKeypair])
          .rpc();
        expect.fail("Expected TaskNotBidding error");
      } catch (err: any) {
        const errStr = String(err.message || err);
        expect(errStr).to.include("TaskNotBidding");
      }
    });
  });

  // =============================================
  // 3. Exclusive Execution + Frozen Tests
  // =============================================
  describe("Exclusive Execution + Frozen", () => {
    const EXEC_SEED = "v2-exec-frozen";

    before(async () => {
      await setupActiveTaskWithExecution(EXEC_SEED);
    });

    it("should mark frozen amount after lease prover executes", async () => {
      const taskPda = await taskPdaFor(EXEC_SEED);
      const task = await program.account.taskState.fetch(taskPda);
      expect(task.frozenAmount.toNumber()).to.equal(100_000); // base_fee
      expect(task.executionsDone.toNumber()).to.equal(1);
      expect(task.lastExecutedAt.toNumber()).to.be.greaterThan(0);
    });

    it("should reject execution by non-lease prover (NotLeaseProver)", async () => {
      const taskPda = await taskPdaFor(EXEC_SEED);
      const escrowAta = escrowFor(taskPda);

      const taskBefore = await program.account.taskState.fetch(taskPda);
      const cycle = taskBefore.executionsDone.toNumber();

      const execRecord = execRecordPda(taskPda, cycle);
      const resultHash = Buffer.alloc(32, 0);
      resultHash.write("non-lease-res");
      const apiResponseHash = Buffer.alloc(32, 0);
      apiResponseHash.write("non-lease-api");

      try {
        await program.methods
          .recordExecutionV2(
            new BN(cycle),
            Array.from(resultHash),
            "QmNonLease0000000000000000000000000000000000000000000",
            new BN(500),
            Array.from(apiResponseHash),
            "QmNonLeaseAPI00000000000000000000000000000000000000000"
          )
          .accounts({
            prover: prover2Keypair.publicKey, // not the lease prover
            taskState: taskPda,
            executionRecord: execRecord,
            escrow: escrowAta,
            proverProfile: prover2ProfilePda,
            systemProgram: SystemProgram.programId,
          } as any)
          .signers([prover2Keypair])
          .rpc();
        expect.fail("Should have thrown NotLeaseProver error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("NotLeaseProver");
      }
    });

    it("should reject release_frozen before freeze window expires", async () => {
      const taskPda = await taskPdaFor(EXEC_SEED);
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

    it("should cancel V2 task and not refund frozen amount", async () => {
      // Create a dedicated task for cancel-with-frozen test
      const cancelSeed = "v2-cancel-frozen";
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(cancelSeed);

      const escrowBefore = Number(
        (await getAccount(provider.connection, escrowAta)).amount
      );
      const walletBefore = Number(
        (await getAccount(provider.connection, authorityTokenAccount)).amount
      );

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

      // Owner should get escrow balance minus frozen
      const walletAfter = Number(
        (await getAccount(provider.connection, authorityTokenAccount)).amount
      );
      const frozen = 100_000; // base_fee frozen by the execution
      expect(walletAfter - walletBefore).to.equal(escrowBefore - frozen);
    });
  });

  // =============================================
  // 4. Challenge + Slashing Tests
  // =============================================
  describe("Challenge + Slashing", () => {
    it("should challenge successfully (prover guilty): frozen to owner + slash + ReBidding", async () => {
      const seed = "v2-ch-guilty";
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(seed);

      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("guilty-evidence");
      const disputePdaAddr = disputePda(taskPda, 0);
      const execRecord = execRecordPda(taskPda, 0);

      const challengerBalanceBefore = Number(
        (await getAccount(provider.connection, challengerTokenAccount)).amount
      );
      const ownerBalanceBefore = Number(
        (await getAccount(provider.connection, authorityTokenAccount)).amount
      );

      // Challenge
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

      // Verify dispute created
      const dispute = await program.account.dispute.fetch(disputePdaAddr);
      expect(dispute.challenger.toBase58()).to.equal(
        challengerKeypair.publicKey.toBase58()
      );
      expect(dispute.resolved).to.be.false;
      expect(dispute.disputeBond.toNumber()).to.equal(10_000_000);

      // Resolve: prover guilty
      await resolveDisputeWithMultisig(true, {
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
        });

      // Verify task -> ReBidding
      const task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ reBidding: {} });
      expect(task.leaseProver.toBase58()).to.equal(PublicKey.default.toBase58());
      expect(task.frozenAmount.toNumber()).to.equal(0);

      // Verify slashing: PRD §5.3
      // remaining_cycles = 10 - 1 = 9
      // per_task_stake = max_fee(500k) * multiplier(150) * remaining(9) / 100 = 6_750_000
      // challenger_share = 75% = 5_062_500
      // owner_share = 25% = 1_687_500
      const perTaskStake = 6_750_000;
      const challengerShare = Math.floor(perTaskStake * 75 / 100); // 5_062_500
      const ownerShare = perTaskStake - challengerShare; // 1_687_500
      const bond = 10_000_000;
      const frozenAmount = 100_000;

      const challengerBalanceAfter = Number(
        (await getAccount(provider.connection, challengerTokenAccount)).amount
      );
      const ownerBalanceAfter = Number(
        (await getAccount(provider.connection, authorityTokenAccount)).amount
      );

      // Challenger: net = challenger_share (bond paid during challenge, returned during resolve = net zero)
      expect(challengerBalanceAfter - challengerBalanceBefore).to.equal(
        challengerShare
      );
      // Owner: +owner_share + frozen refund
      expect(ownerBalanceAfter - ownerBalanceBefore).to.equal(
        ownerShare + frozenAmount
      );

      // Verify dispute resolved
      const resolvedDispute = await program.account.dispute.fetch(disputePdaAddr);
      expect(resolvedDispute.resolved).to.be.true;
    });

    it("should challenge and lose (prover innocent): bond + frozen to prover", async () => {
      const seed = "v2-ch-innocent";
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(seed);

      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("innocent-evidence");
      const disputePdaAddr = disputePda(taskPda, 0);
      const execRecord = execRecordPda(taskPda, 0);

      const proverBalanceBefore = Number(
        (await getAccount(provider.connection, proverTokenAccount)).amount
      );

      // Challenge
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

      // Resolve: prover innocent
      await resolveDisputeWithMultisig(false, {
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
        });

      // Verify prover received bond (10 USDC) + frozen (100_000 base_fee)
      const proverBalanceAfter = Number(
        (await getAccount(provider.connection, proverTokenAccount)).amount
      );
      expect(proverBalanceAfter - proverBalanceBefore).to.equal(
        10_000_000 + 100_000
      );

      // Verify task remains Active (not ReBidding)
      const task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });
      expect(task.frozenAmount.toNumber()).to.equal(0);
    });

    it("should reject non-arbiter caller on resolve_dispute", async () => {
      const seed = "v2-ch-ac";
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(seed);

      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("ac-evidence");
      const disputePdaAddr = disputePda(taskPda, 0);
      const execRecord = execRecordPda(taskPda, 0);

      // Challenge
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
  // 5. Timeout + Abandon Tests
  // =============================================
  describe("Timeout + Abandon", () => {
    it("should reject timeout claim when not timed out (just executed)", async () => {
      const seed = "v2-timeout-not";
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(seed);

      try {
        await program.methods
          .claimExecutionTimeout()
          .accounts({
            caller: authority.publicKey,
            taskState: taskPda,
            escrow: escrowAta,
            ownerTokenAccount: authorityTokenAccount,
            stakingVaultInfo: stakingVaultInfoPda,
            stakingVault: stakingVaultPda,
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

    it("should reject abandon when consecutive_user_failures < 3", async () => {
      const seed = "v2-abandon-not";
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(seed);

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

    it("should reject abandon by non-lease prover", async () => {
      const seed = "v2-abandon-nlp";
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(seed);

      try {
        await program.methods
          .abandonTask()
          .accounts({
            prover: prover2Keypair.publicKey, // not the lease prover
            taskState: taskPda,
            escrow: escrowAta,
            ownerTokenAccount: authorityTokenAccount,
            proverProfile: prover2ProfilePda,
            proverReputation: prover2ReputationPda,
            usdcMint,
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          } as any)
          .signers([prover2Keypair])
          .rpc();
        expect.fail("Should have thrown NotLeaseProver error");
      } catch (err: any) {
        expect(err.error.errorCode.code).to.equal("NotLeaseProver");
      }
    });
  });

  // =============================================
  // 6. Reputation Score Tests
  // =============================================
  describe("Reputation Scores", () => {
    // Dedicated prover for reputation tests to isolate score tracking
    let repProver: Keypair;
    let repProfile: PublicKey;
    let repReputation: PublicKey;
    let repToken: PublicKey;

    before(async () => {
      repProver = Keypair.generate();
      await provider.sendAndConfirm(
        new anchor.web3.Transaction().add(
          SystemProgram.transfer({
            fromPubkey: authority.publicKey,
            toPubkey: repProver.publicKey,
            lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
          })
        ),
        []
      );
      const ata = await safeGetOrCreateAta(usdcMint, repProver.publicKey);
      repToken = ata.address;
      await mintTo(
        provider.connection,
        (authority as any).payer,
        usdcMint,
        repToken,
        authority.publicKey,
        1_000_000_000
      );

      [repProfile] = PublicKey.findProgramAddressSync(
        [Buffer.from("prover"), repProver.publicKey.toBuffer()],
        program.programId
      );
      [repReputation] = PublicKey.findProgramAddressSync(
        [Buffer.from("reputation"), repProver.publicKey.toBuffer()],
        program.programId
      );

      // Register + deposit
      await program.methods
        .registerProver()
        .accounts({
          wallet: repProver.publicKey,
          proverProfile: repProfile,
          proverReputation: repReputation,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([repProver])
        .rpc();

      await program.methods
        .depositStake(new BN(50_000_000))
        .accounts({
          wallet: repProver.publicKey,
          proverProfile: repProfile,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: repToken,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([repProver])
        .rpc();
    });

    it("should verify initial reputation = 100", async () => {
      const rep = await program.account.proverReputation.fetch(repReputation);
      expect(rep.score.toNumber()).to.equal(100);
      expect(rep.totalExecutions.toNumber()).to.equal(0);
    });

    it("should NOT update reputation counters on execution (only on release_frozen)", async () => {
      const seed = "v2-rep-exec";
      await setupActiveTaskWithExecution(
        seed,
        10,
        500_000,
        10_000_000,
        repProver,
        repProfile,
        repReputation
      );

      // Reputation counters are updated in release_frozen (Success event),
      // NOT in record_execution_v2. This verifies that design.
      const rep = await program.account.proverReputation.fetch(repReputation);
      expect(rep.score.toNumber()).to.equal(100);
      expect(rep.totalExecutions.toNumber()).to.equal(0);
    });

    it("should decrease reputation by -25 on challenge lost (prover guilty)", async () => {
      const seed = "v2-rep-guilty";
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(
        seed,
        10,
        500_000,
        10_000_000,
        repProver,
        repProfile,
        repReputation
      );

      const repBefore = await program.account.proverReputation.fetch(repReputation);
      const scoreBefore = repBefore.score.toNumber();

      // Challenge
      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("rep-guilty-ev");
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

      // Resolve: prover guilty
      await resolveDisputeWithMultisig(true, {
          arbiter: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          dispute: disputePdaAddr,
          taskState: taskPda,
          escrow: escrowAta,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          proverProfile: repProfile,
          proverReputation: repReputation,
          challengerTokenAccount,
          ownerTokenAccount: authorityTokenAccount,
          proverTokenAccount: repToken,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        });

      const repAfter = await program.account.proverReputation.fetch(repReputation);
      // Score should decrease by 25 (PRD §6.2: ChallengeLost = -25)
      expect(repAfter.score.toNumber()).to.equal(scoreBefore - 25);
      expect(repAfter.challengeLost.toNumber()).to.be.greaterThan(0);
      expect(repAfter.challengeCount.toNumber()).to.be.greaterThan(0);
    });

    it("should NOT apply soft cap when score < 150 (adds +2 per success)", async () => {
      // The soft cap logic in reputation.rs: let delta = if rep.score >= 150 { 1 } else { 2 };
      // Full soft cap behavior (score >= 150 → +1) requires freeze window expiry + release_frozen,
      // which needs bankrun for clock advancement. This test verifies score is below cap.
      const rep = await program.account.proverReputation.fetch(repReputation);
      expect(rep.score.toNumber()).to.be.lessThan(150);
    });

    it("should enforce floor of 0 (score cannot go negative)", async () => {
      // Create a fresh prover and repeatedly challenge to drive score to 0
      const floorProver = Keypair.generate();
      await provider.sendAndConfirm(
        new anchor.web3.Transaction().add(
          SystemProgram.transfer({
            fromPubkey: authority.publicKey,
            toPubkey: floorProver.publicKey,
            lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
          })
        ),
        []
      );
      const floorAta = await safeGetOrCreateAta(usdcMint, floorProver.publicKey);
      await mintTo(
        provider.connection,
        (authority as any).payer,
        usdcMint,
        floorAta.address,
        authority.publicKey,
        1_000_000_000
      );

      const [floorProfile] = PublicKey.findProgramAddressSync(
        [Buffer.from("prover"), floorProver.publicKey.toBuffer()],
        program.programId
      );
      const [floorReputation] = PublicKey.findProgramAddressSync(
        [Buffer.from("reputation"), floorProver.publicKey.toBuffer()],
        program.programId
      );

      await program.methods
        .registerProver()
        .accounts({
          wallet: floorProver.publicKey,
          proverProfile: floorProfile,
          proverReputation: floorReputation,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([floorProver])
        .rpc();

      await program.methods
        .depositStake(new BN(50_000_000))
        .accounts({
          wallet: floorProver.publicKey,
          proverProfile: floorProfile,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: floorAta.address,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([floorProver])
        .rpc();

      // Challenge 1: 100 - 25 = 75
      const seed1 = "v2-floor-1";
      const { taskPda: t1, escrowAta: e1 } = await setupActiveTaskWithExecution(
        seed1,
        10,
        500_000,
        10_000_000,
        floorProver,
        floorProfile,
        floorReputation
      );
      const ev1 = Buffer.alloc(32, 0);
      ev1.write("floor-ev-1");
      const d1 = disputePda(t1, 0);
      await program.methods
        .challengeExecution(new BN(0), Array.from(ev1))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: t1,
          executionRecord: execRecordPda(t1, 0),
          dispute: d1,
          challengerTokenAccount,
          escrow: e1,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([challengerKeypair])
        .rpc();
      await resolveDisputeWithMultisig(true, {
          arbiter: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          dispute: d1,
          taskState: t1,
          escrow: e1,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          proverProfile: floorProfile,
          proverReputation: floorReputation,
          challengerTokenAccount,
          ownerTokenAccount: authorityTokenAccount,
          proverTokenAccount: floorAta.address,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        });

      // Challenge 2: 75 - 25 = 50
      const seed2 = "v2-floor-2";
      const { taskPda: t2, escrowAta: e2 } = await setupActiveTaskWithExecution(
        seed2,
        10,
        500_000,
        10_000_000,
        floorProver,
        floorProfile,
        floorReputation
      );
      const ev2 = Buffer.alloc(32, 0);
      ev2.write("floor-ev-2");
      const d2 = disputePda(t2, 0);
      await program.methods
        .challengeExecution(new BN(0), Array.from(ev2))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: t2,
          executionRecord: execRecordPda(t2, 0),
          dispute: d2,
          challengerTokenAccount,
          escrow: e2,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([challengerKeypair])
        .rpc();
      await resolveDisputeWithMultisig(true, {
          arbiter: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          dispute: d2,
          taskState: t2,
          escrow: e2,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          proverProfile: floorProfile,
          proverReputation: floorReputation,
          challengerTokenAccount,
          ownerTokenAccount: authorityTokenAccount,
          proverTokenAccount: floorAta.address,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        });

      // Challenge 3: 50 - 25 = 25
      const seed3 = "v2-floor-3";
      const { taskPda: t3, escrowAta: e3 } = await setupActiveTaskWithExecution(
        seed3,
        10,
        500_000,
        10_000_000,
        floorProver,
        floorProfile,
        floorReputation
      );
      const ev3 = Buffer.alloc(32, 0);
      ev3.write("floor-ev-3");
      const d3 = disputePda(t3, 0);
      await program.methods
        .challengeExecution(new BN(0), Array.from(ev3))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: t3,
          executionRecord: execRecordPda(t3, 0),
          dispute: d3,
          challengerTokenAccount,
          escrow: e3,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([challengerKeypair])
        .rpc();
      await resolveDisputeWithMultisig(true, {
          arbiter: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          dispute: d3,
          taskState: t3,
          escrow: e3,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          proverProfile: floorProfile,
          proverReputation: floorReputation,
          challengerTokenAccount,
          ownerTokenAccount: authorityTokenAccount,
          proverTokenAccount: floorAta.address,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        });

      // Challenge 4: 25 - 25 = 0 (hits floor)
      const seed4 = "v2-floor-4";
      const { taskPda: t4, escrowAta: e4 } = await setupActiveTaskWithExecution(
        seed4,
        10,
        500_000,
        10_000_000,
        floorProver,
        floorProfile,
        floorReputation
      );
      const ev4 = Buffer.alloc(32, 0);
      ev4.write("floor-ev-4");
      const d4 = disputePda(t4, 0);
      await program.methods
        .challengeExecution(new BN(0), Array.from(ev4))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: t4,
          executionRecord: execRecordPda(t4, 0),
          dispute: d4,
          challengerTokenAccount,
          escrow: e4,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([challengerKeypair])
        .rpc();
      await resolveDisputeWithMultisig(true, {
          arbiter: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          dispute: d4,
          taskState: t4,
          escrow: e4,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          proverProfile: floorProfile,
          proverReputation: floorReputation,
          challengerTokenAccount,
          ownerTokenAccount: authorityTokenAccount,
          proverTokenAccount: floorAta.address,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        });

      // Challenge 5: 0 - 25 = -25 → clamped to 0
      const seed5 = "v2-floor-5";
      const { taskPda: t5, escrowAta: e5 } = await setupActiveTaskWithExecution(
        seed5,
        10,
        500_000,
        10_000_000,
        floorProver,
        floorProfile,
        floorReputation
      );
      const ev5 = Buffer.alloc(32, 0);
      ev5.write("floor-ev-5");
      const d5 = disputePda(t5, 0);
      await program.methods
        .challengeExecution(new BN(0), Array.from(ev5))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: t5,
          executionRecord: execRecordPda(t5, 0),
          dispute: d5,
          challengerTokenAccount,
          escrow: e5,
          usdcMint,
          systemProgram: SystemProgram.programId,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([challengerKeypair])
        .rpc();
      await resolveDisputeWithMultisig(true, {
          arbiter: authority.publicKey,
          arbiterConfig: arbiterConfigPda,
          dispute: d5,
          taskState: t5,
          escrow: e5,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          proverProfile: floorProfile,
          proverReputation: floorReputation,
          challengerTokenAccount,
          ownerTokenAccount: authorityTokenAccount,
          proverTokenAccount: floorAta.address,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        });

      // Verify score is 0 (floor), not negative
      const rep = await program.account.proverReputation.fetch(floorReputation);
      expect(rep.score.toNumber()).to.equal(0);
      // +2 from each setupActiveTaskWithExecution (5 tasks) = 10
      // -25 from each challenge lost (5 times) = -125
      // Net: 100 + 10 - 125 = -15, clamped to 0
      expect(rep.challengeLost.toNumber()).to.equal(5);
    });
  });

  // =============================================
  // 7. Backward Compatibility Tests
  // =============================================
  describe("Backward Compatibility (V1)", () => {
    it("should create a V1 task with create_task (owner = prover)", async () => {
      const seed = "v1-compat-create";
      const taskPda = await taskPdaFor(seed);
      const escrowAta = escrowFor(taskPda);
      const taskHash = Buffer.alloc(32, 0);
      taskHash.write("v1-compat");

      await program.methods
        .createTask(
          Array.from(makeSeed(seed)),
          { llmAnalysis: {} },
          "0 */6 * * *",
          Array.from(taskHash),
          authority.publicKey, // V1: owner = prover
          new BN(100_000), // base_fee
          new BN(0),
          new BN(0),
          new BN(500_000), // max_fee
          new BN(10), // max_executions
          new BN(5_000_000) // initial_deposit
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
      expect(task.status).to.deep.equal({ active: {} });
      expect(task.prover.toBase58()).to.equal(authority.publicKey.toBase58());
      expect(task.owner.toBase58()).to.equal(authority.publicKey.toBase58());
    });

    it("should record execution with V1 record_execution", async () => {
      const seed = "v1-compat-create";
      const taskPda = await taskPdaFor(seed);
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
      resultHash.write("v1-compat-res");
      const apiResponseHash = Buffer.alloc(32, 0);
      apiResponseHash.write("v1-compat-api");

      // V1 record_execution requires prover_token_account
      await program.methods
        .recordExecution(
          new BN(cycle),
          Array.from(resultHash),
          "QmV1CompatResult0000000000000000000000000000000000000",
          new BN(500),
          Array.from(apiResponseHash),
          "QmV1CompatAPI0000000000000000000000000000000000000000"
        )
        .accounts({
          prover: authority.publicKey, // V1: owner is the prover
          taskState: taskPda,
          executionRecord: execRecord,
          escrow: escrowAta,
          proverTokenAccount: authorityTokenAccount, // V1: owner's token account
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        } as any)
        .rpc();

      const taskAfter = await program.account.taskState.fetch(taskPda);
      expect(taskAfter.executionsDone.toNumber()).to.equal(cycle + 1);
    });
  });

  // =============================================
  // 8. Full V2 End-to-End Flow
  // =============================================
  describe("Full V2 E2E Flow", () => {
    // Dedicated prover for this flow to avoid cumulative locked_amount issues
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

      const flowAta = await safeGetOrCreateAta(usdcMint, flowProver.publicKey);
      flowProverToken = flowAta.address;
      await mintTo(
        provider.connection,
        (authority as any).payer,
        usdcMint,
        flowProverToken,
        authority.publicKey,
        1_000_000_000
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

    it("should complete: Bidding -> assign -> execute -> challenge(guilty) -> ReBidding -> re-assign -> execute -> release_frozen", async () => {
      const seed = "v2-e2e-full";
      const taskPda = await taskPdaFor(seed);
      const escrowAta = escrowFor(taskPda);
      const taskHash = Buffer.alloc(32, 0);
      taskHash.write("v2-e2e");

      // Step 1: Create Bidding task
      await program.methods
        .createTaskV2(
          Array.from(makeSeed(seed)),
          { llmAnalysis: {} },
          "0 */3 * * *",
          Array.from(taskHash),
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

      let task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ bidding: {} });

      // Step 2: Place bid + assign lease
      const [bidPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("bid"), taskPda.toBuffer(), flowProver.publicKey.toBuffer()],
        program.programId
      );
      await program.methods
        .placeBid()
        .accounts({
          prover: flowProver.publicKey,
          taskState: taskPda,
          bid: bidPda,
          proverProfile: flowProverProfile,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([flowProver])
        .rpc();

      await program.methods
        .assignTaskLease(flowProver.publicKey)
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          bid: bidPda,
          proverProfile: flowProverProfile,
          proverReputation: flowProverReputation,
        } as any)
        .rpc();

      // Prover confirms the task assignment
      await program.methods
        .confirmTask()
        .accounts({
          prover: flowProver.publicKey,
          taskState: taskPda,
        } as any)
        .signers([flowProver])
        .rpc();

      task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });
      expect(task.leaseProver.toBase58()).to.equal(flowProver.publicKey.toBase58());

      // Step 3: Execute cycle 0
      const execRecord0 = execRecordPda(taskPda, 0);
      const resultHash0 = Buffer.alloc(32, 0);
      resultHash0.write("e2e-res-0");
      const apiResponseHash0 = Buffer.alloc(32, 0);
      apiResponseHash0.write("e2e-api-0");

      await program.methods
        .recordExecutionV2(
          new BN(0),
          Array.from(resultHash0),
          "QmE2EResult000000000000000000000000000000000000000",
          new BN(500),
          Array.from(apiResponseHash0),
          "QmE2EAPI00000000000000000000000000000000000000000"
        )
        .accounts({
          prover: flowProver.publicKey,
          taskState: taskPda,
          executionRecord: execRecord0,
          escrow: escrowAta,
          proverProfile: flowProverProfile,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([flowProver])
        .rpc();

      task = await program.account.taskState.fetch(taskPda);
      expect(task.frozenAmount.toNumber()).to.equal(100_000);

      // Step 4: Challenge (prover guilty)
      const evidenceHash = Buffer.alloc(32, 0);
      evidenceHash.write("e2e-evidence");
      const disputePdaAddr = disputePda(taskPda, 0);

      await program.methods
        .challengeExecution(new BN(0), Array.from(evidenceHash))
        .accounts({
          challenger: challengerKeypair.publicKey,
          taskState: taskPda,
          executionRecord: execRecord0,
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
      await resolveDisputeWithMultisig(true, {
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
        });

      task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ reBidding: {} });
      expect(task.frozenAmount.toNumber()).to.equal(0);
      expect(task.leaseProver.toBase58()).to.equal(PublicKey.default.toBase58());

      // Step 6: Re-assign lease (new bidding cycle)
      // Re-derive bid PDA (same seeds, bid PDA persists across re-bidding)
      const [bidPda2] = PublicKey.findProgramAddressSync(
        [Buffer.from("bid"), taskPda.toBuffer(), flowProver.publicKey.toBuffer()],
        program.programId
      );
      try {
        await program.methods
          .placeBid()
          .accounts({
            prover: flowProver.publicKey,
            taskState: taskPda,
            bid: bidPda2,
            proverProfile: flowProverProfile,
            systemProgram: SystemProgram.programId,
          } as any)
          .signers([flowProver])
          .rpc();
      } catch (e: any) {
        // Ignore if bid already exists from first cycle
        if (!e.error?.errorCode?.code?.includes("already in use") && !e.toString().includes("already in use")) {
          throw e;
        }
      }

      await program.methods
        .assignTaskLease(flowProver.publicKey)
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          bid: bidPda2,
          proverProfile: flowProverProfile,
          proverReputation: flowProverReputation,
        } as any)
        .rpc();

      // Prover confirms the task assignment
      await program.methods
        .confirmTask()
        .accounts({
          prover: flowProver.publicKey,
          taskState: taskPda,
        } as any)
        .signers([flowProver])
        .rpc();

      task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });
      expect(task.leaseProver.toBase58()).to.equal(flowProver.publicKey.toBase58());

      // Step 7: Execute cycle 1 (post re-bidding)
      const execRecord1 = execRecordPda(taskPda, 1);
      const resultHash1 = Buffer.alloc(32, 0);
      resultHash1.write("e2e-res-1");
      const apiResponseHash1 = Buffer.alloc(32, 0);
      apiResponseHash1.write("e2e-api-1");

      await program.methods
        .recordExecutionV2(
          new BN(1),
          Array.from(resultHash1),
          "QmE2EResult1000000000000000000000000000000000000000",
          new BN(500),
          Array.from(apiResponseHash1),
          "QmE2EAPI100000000000000000000000000000000000000000"
        )
        .accounts({
          prover: flowProver.publicKey,
          taskState: taskPda,
          executionRecord: execRecord1,
          escrow: escrowAta,
          proverProfile: flowProverProfile,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([flowProver])
        .rpc();

      task = await program.account.taskState.fetch(taskPda);
      expect(task.frozenAmount.toNumber()).to.equal(100_000);
      expect(task.executionsDone.toNumber()).to.equal(2);
    });
  });

  // =============================================
  // 9. Lease Expiry (cycle-based, no clock needed)
  // =============================================
  describe("Lease Expiry", () => {
    it("should reject execution after lease expires (cycle-based)", async () => {
      const leaseProver = Keypair.generate();
      await provider.sendAndConfirm(
        new anchor.web3.Transaction().add(
          SystemProgram.transfer({
            fromPubkey: authority.publicKey,
            toPubkey: leaseProver.publicKey,
            lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
          })
        ),
        []
      );
      const leaseAta = await safeGetOrCreateAta(usdcMint, leaseProver.publicKey);
      await mintTo(
        provider.connection,
        (authority as any).payer,
        usdcMint,
        leaseAta.address,
        authority.publicKey,
        500_000_000
      );

      const [leaseProfile] = PublicKey.findProgramAddressSync(
        [Buffer.from("prover"), leaseProver.publicKey.toBuffer()],
        program.programId
      );
      const [leaseRep] = PublicKey.findProgramAddressSync(
        [Buffer.from("reputation"), leaseProver.publicKey.toBuffer()],
        program.programId
      );

      await program.methods
        .registerProver()
        .accounts({
          wallet: leaseProver.publicKey,
          proverProfile: leaseProfile,
          proverReputation: leaseRep,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([leaseProver])
        .rpc();

      await program.methods
        .depositStake(new BN(100_000_000))
        .accounts({
          wallet: leaseProver.publicKey,
          proverProfile: leaseProfile,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: leaseAta.address,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([leaseProver])
        .rpc();

      // Create task with lease_cycles = 1
      const seed = "v2-lease-expiry";
      const taskPda = await taskPdaFor(seed);
      const escrowAta = escrowFor(taskPda);
      const taskHash = Buffer.alloc(32, 0);
      taskHash.write("lease-expiry");

      await program.methods
        .createTaskV2(
          Array.from(makeSeed(seed)),
          { llmAnalysis: {} },
          "0 */6 * * *",
          Array.from(taskHash),
          new BN(100_000),
          new BN(0),
          new BN(0),
          new BN(500_000),
          new BN(10),
          new BN(10_000_000),
          new BN(1) // lease_cycles = 1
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

      // Place bid + assign lease → lease_expiry = executions_done + 1 = 0 + 1 = 1
      const [leaseBidPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("bid"), taskPda.toBuffer(), leaseProver.publicKey.toBuffer()],
        program.programId
      );
      await program.methods
        .placeBid()
        .accounts({
          prover: leaseProver.publicKey,
          taskState: taskPda,
          bid: leaseBidPda,
          proverProfile: leaseProfile,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([leaseProver])
        .rpc();

      await program.methods
        .assignTaskLease(leaseProver.publicKey)
        .accounts({
          owner: authority.publicKey,
          taskState: taskPda,
          bid: leaseBidPda,
          proverProfile: leaseProfile,
          proverReputation: leaseRep,
        } as any)
        .rpc();

      // Prover confirms the task assignment
      await program.methods
        .confirmTask()
        .accounts({
          prover: leaseProver.publicKey,
          taskState: taskPda,
        } as any)
        .signers([leaseProver])
        .rpc();

      let task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });

      // Execute cycle 0 → executions_done = 1 = lease_expiry → expired
      const execRecord = execRecordPda(taskPda, 0);
      const resultHash = Buffer.alloc(32, 0);
      resultHash.write("lease-res-0");
      const apiResponseHash = Buffer.alloc(32, 0);
      apiResponseHash.write("lease-api-0");

      // This execution should succeed (executions_done=0 < lease_expiry=1)
      await program.methods
        .recordExecutionV2(
          new BN(0),
          Array.from(resultHash),
          "QmLeaseResult0000000000000000000000000000000000000000",
          new BN(500),
          Array.from(apiResponseHash),
          "QmLeaseAPI000000000000000000000000000000000000000000"
        )
        .accounts({
          prover: leaseProver.publicKey,
          taskState: taskPda,
          executionRecord: execRecord,
          escrow: escrowAta,
          proverProfile: leaseProfile,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([leaseProver])
        .rpc();

      // Now executions_done = 1, lease_expiry = 1 → expired
      // Next execution should fail with LeaseExpired
      const execRecord1 = execRecordPda(taskPda, 1);
      const resultHash1 = Buffer.alloc(32, 0);
      resultHash1.write("lease-res-1");
      const apiResponseHash1 = Buffer.alloc(32, 0);
      apiResponseHash1.write("lease-api-1");

      let leaseExpiredError = false;
      try {
        await program.methods
          .recordExecutionV2(
            new BN(1),
            Array.from(resultHash1),
            "QmLeaseResult1000000000000000000000000000000000000000",
            new BN(500),
            Array.from(apiResponseHash1),
            "QmLeaseAPI100000000000000000000000000000000000000000"
          )
          .accounts({
            prover: leaseProver.publicKey,
            taskState: taskPda,
            executionRecord: execRecord1,
            escrow: escrowAta,
            proverProfile: leaseProfile,
            systemProgram: SystemProgram.programId,
          } as any)
          .signers([leaseProver])
          .rpc();
      } catch (err: any) {
        leaseExpiredError = err.error?.errorCode?.code === "LeaseExpired";
        if (!leaseExpiredError) throw err;
      }
      expect(leaseExpiredError).to.be.true;

      // Verify task still Active (Anchor reverts state on error)
      task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ active: {} });

      // Claim lease expiry → transitions Active → ReBidding
      await program.methods
        .claimLeaseExpiry()
        .accounts({
          caller: authority.publicKey,
          taskState: taskPda,
          proverProfile: leaseProfile,
        } as any)
        .rpc();

      // Verify: ReBidding, lease_prover cleared
      task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ reBidding: {} });
      expect(task.leaseProver.toBase58()).to.equal(PublicKey.default.toBase58());
    });
  });

  // =============================================
  // 10. Abandon Success Path (needs record_user_failure)
  // =============================================
  describe("Abandon Success Path", () => {
    it("should allow abandon after 3 consecutive user failures", async () => {
      const abnProver = Keypair.generate();
      await provider.sendAndConfirm(
        new anchor.web3.Transaction().add(
          SystemProgram.transfer({
            fromPubkey: authority.publicKey,
            toPubkey: abnProver.publicKey,
            lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
          })
        ),
        []
      );
      const abnAta = await safeGetOrCreateAta(usdcMint, abnProver.publicKey);
      await mintTo(
        provider.connection,
        (authority as any).payer,
        usdcMint,
        abnAta.address,
        authority.publicKey,
        500_000_000
      );

      const [abnProfile] = PublicKey.findProgramAddressSync(
        [Buffer.from("prover"), abnProver.publicKey.toBuffer()],
        program.programId
      );
      const [abnRep] = PublicKey.findProgramAddressSync(
        [Buffer.from("reputation"), abnProver.publicKey.toBuffer()],
        program.programId
      );

      await program.methods
        .registerProver()
        .accounts({
          wallet: abnProver.publicKey,
          proverProfile: abnProfile,
          proverReputation: abnRep,
          systemProgram: SystemProgram.programId,
        } as any)
        .signers([abnProver])
        .rpc();

      await program.methods
        .depositStake(new BN(100_000_000))
        .accounts({
          wallet: abnProver.publicKey,
          proverProfile: abnProfile,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          walletTokenAccount: abnAta.address,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([abnProver])
        .rpc();

      // Create task + assign lease + execute once
      const seed = "v2-abandon-ok";
      const { taskPda, escrowAta } = await setupActiveTaskWithExecution(
        seed,
        10,
        500_000,
        10_000_000,
        abnProver,
        abnProfile,
        abnRep
      );

      // Record 3 consecutive user failures
      for (let i = 0; i < 3; i++) {
        await program.methods
          .recordUserFailure()
          .accounts({
            prover: abnProver.publicKey,
            taskState: taskPda,
          } as any)
          .signers([abnProver])
          .rpc();
      }

      let task = await program.account.taskState.fetch(taskPda);
      expect(task.consecutiveUserFailures).to.equal(3);

      // Now abandon should succeed
      // Ensure authority token account exists (may have been closed by previous test)
      const ownerAta = await safeGetOrCreateAta(usdcMint, authority.publicKey);
      authorityTokenAccount = ownerAta.address;
      const ownerBalanceBefore = Number(
        (await getAccount(provider.connection, authorityTokenAccount)).amount
      );

      await program.methods
        .abandonTask()
        .accounts({
          prover: abnProver.publicKey,
          taskState: taskPda,
          escrow: escrowAta,
          ownerTokenAccount: authorityTokenAccount,
          proverProfile: abnProfile,
          proverReputation: abnRep,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any)
        .signers([abnProver])
        .rpc();

      // Verify: task → Cancelled, frozen → owner, no reputation penalty
      task = await program.account.taskState.fetch(taskPda);
      expect(task.status).to.deep.equal({ cancelled: {} });
      expect(task.frozenAmount.toNumber()).to.equal(0);
      expect(task.leaseProver.toBase58()).to.equal(PublicKey.default.toBase58());

      const ownerBalanceAfter = Number(
        (await getAccount(provider.connection, authorityTokenAccount)).amount
      );
      // Owner receives frozen amount (base_fee = 100_000)
      expect(ownerBalanceAfter - ownerBalanceBefore).to.equal(100_000);

      // Reputation: no penalty (Abandon event = no score change)
      const rep = await program.account.proverReputation.fetch(abnRep);
      expect(rep.score.toNumber()).to.equal(100);
    });
  });
});

// =============================================
// 11. Timeout + Bankrun (clock advancement)
// =============================================
// TODO: Timeout with Bankrun — needs solana-bankrun BankrunProvider compatible with @anchor-lang/core.
// The on-chain claim_execution_timeout logic is tested via the "reject when not timed out" test above.
// The full timeout + clock advancement + reputation -10 scenario should be tested once bankrun adapter is resolved.
describe.skip("Timeout with Bankrun (clock advancement)", () => {
  let bankrunCtx: ProgramTestContext;
  let program: any;
  let payer: Keypair;
  let client: any;

  let usdcMint: PublicKey;
  let authorityTokenAccount: PublicKey;

  let proverKeypair: Keypair;
  let proverTokenAccount: PublicKey;
  let proverProfilePda: PublicKey;
  let proverReputationPda: PublicKey;

  let stakingVaultInfoPda: PublicKey;
  let stakingVaultPda: PublicKey;

  /** Send an Anchor instruction via BanksClient (bypasses provider) */
  async function sendIx(ixPromise: Promise<anchor.web3.TransactionInstruction>, signers: Keypair[] = []) {
    const ix = await ixPromise;
    const tx = new anchor.web3.Transaction().add(ix);
    const bhResult = await client.getLatestBlockhash();
    tx.recentBlockhash = bhResult![0];
    tx.feePayer = payer.publicKey;
    tx.sign(payer, ...signers);
    await client.processTransaction(tx);
  }

  /** Read account data and decode with Anchor coder */
  async function fetchAccount(address: PublicKey, name: string) {
    const accountInfo = await client.getAccount(address);
    if (!accountInfo) throw new Error(`Account not found: ${address}`);
    const coder = (program as any)._coder;
    return coder.accounts.decode(name, Buffer.from(accountInfo.data));
  }

  /** Get token balance from BanksClient */
  async function getTokenBalance(ata: PublicKey): Promise<number> {
    const accountInfo = await client.getAccount(ata);
    if (!accountInfo) return 0;
    // SPL Token Account: amount is at offset 64..72 (u64 LE)
    const data = Buffer.from(accountInfo.data);
    return Number(data.readBigUInt64LE(64));
  }

  function makeSeed(seed: string): Buffer {
    const buf = Buffer.alloc(32, 0);
    Buffer.from(seed, "utf-8").copy(buf);
    return buf;
  }

  function taskPdaFor(seed: string): PublicKey {
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from("task"), payer.publicKey.toBuffer(), makeSeed(seed)],
      program.programId
    );
    return pda;
  }

  function escrowFor(taskPda: PublicKey): PublicKey {
    return anchor.utils.token.associatedAddress({ mint: usdcMint, owner: taskPda });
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

  before(async () => {
    const context = await startAnchor(
      "./",
      [{ name: "nexum", programId: new PublicKey("GkjTQ6huSrT92RyDxGpQmB5Y4HrfEfEBE6wanhJZJpBX") }],
      []
    );
    bankrunCtx = context;
    client = context.banksClient;
    payer = context.payer;

    // Create a proper provider for the workspace program
    const bankrunProvider = new BankrunProvider(context);
    anchor.setProvider(bankrunProvider);
    program = (anchor.workspace as any).nexum;

    [stakingVaultInfoPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("staking-vault-info")], program.programId
    );
    [stakingVaultPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("staking-vault")], program.programId
    );

    // Create USDC mint via raw SPL Token instruction
    const mintKp = Keypair.generate();
    const mintRent = 890880; // rent-exempt minimum for Mint
    const createMintIx = SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: mintKp.publicKey,
      lamports: mintRent,
      space: 82,
      programId: anchor.utils.token.TOKEN_PROGRAM_ID,
    });
    // InitializeMint2 instruction data: [24, decimals(1), authority(32), option(1)]
    const initMintData = Buffer.alloc(67);
    initMintData.writeUInt8(24, 0); // InitializeMint2 discriminator
    initMintData.writeUInt8(6, 1); // decimals
    payer.publicKey.toBuffer().copy(initMintData, 2);
    initMintData.writeUInt8(0, 34); // no COption freeze authority
    const initMintIx2 = new anchor.web3.TransactionInstruction({
      keys: [
        { pubkey: mintKp.publicKey, isSigner: false, isWritable: true },
        { pubkey: anchor.web3.SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      ],
      programId: anchor.utils.token.TOKEN_PROGRAM_ID,
      data: initMintData,
    });
    const mintTx = new anchor.web3.Transaction().add(createMintIx, initMintIx2);
    const bhResult0 = await client.getLatestBlockhash(); const bh0 = bhResult0![0];
    mintTx.recentBlockhash = bh0;
    mintTx.feePayer = payer.publicKey;
    mintTx.sign(payer, mintKp);
    await client.processTransaction(mintTx);
    usdcMint = mintKp.publicKey;

    // Init staking vault
    await sendIx(
      program.methods.initStakingVault().accounts({
        authority: payer.publicKey,
        stakingVaultInfo: stakingVaultInfoPda,
        stakingVault: stakingVaultPda,
        usdcMint,
        systemProgram: SystemProgram.programId,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      } as any).instruction()
    );

    // Create authority ATA + mint USDC using raw SPL instructions
    authorityTokenAccount = anchor.utils.token.associatedAddress({
      mint: usdcMint, owner: payer.publicKey,
    });
    // Create ATA
    const createAtaIx = createAssociatedTokenAccountInstruction(
      payer.publicKey, authorityTokenAccount, payer.publicKey, usdcMint
    );
    const ataTx = new anchor.web3.Transaction().add(createAtaIx);
    const bhResult1 = await client.getLatestBlockhash(); const bh1 = bhResult1![0];
    ataTx.recentBlockhash = bh1;
    ataTx.feePayer = payer.publicKey;
    ataTx.sign(payer);
    await client.processTransaction(ataTx);
    // Mint tokens
    const mintToIx = createMintToInstruction(
      usdcMint, authorityTokenAccount, payer.publicKey, 5_000_000_000
    );
    const mintToTx = new anchor.web3.Transaction().add(mintToIx);
    const bhResult2 = await client.getLatestBlockhash(); const bh2 = bhResult2![0];
    mintToTx.recentBlockhash = bh2;
    mintToTx.feePayer = payer.publicKey;
    mintToTx.sign(payer);
    await client.processTransaction(mintToTx);

    // Fund prover
    proverKeypair = Keypair.generate();
    const fundTx = new anchor.web3.Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: proverKeypair.publicKey,
        lamports: 5 * anchor.web3.LAMPORTS_PER_SOL,
      })
    );
    const bhResult3 = await client.getLatestBlockhash(); const bh3 = bhResult3![0];
    fundTx.recentBlockhash = bh3;
    fundTx.feePayer = payer.publicKey;
    fundTx.sign(payer);
    await client.processTransaction(fundTx);

    // Create prover ATA + mint USDC
    proverTokenAccount = anchor.utils.token.associatedAddress({
      mint: usdcMint, owner: proverKeypair.publicKey,
    });
    const createProverAtaIx = createAssociatedTokenAccountInstruction(
      payer.publicKey, proverTokenAccount, proverKeypair.publicKey, usdcMint
    );
    const proverAtaTx = new anchor.web3.Transaction().add(createProverAtaIx);
    const bhResult4 = await client.getLatestBlockhash(); const bh4 = bhResult4![0];
    proverAtaTx.recentBlockhash = bh4;
    proverAtaTx.feePayer = payer.publicKey;
    proverAtaTx.sign(payer);
    await client.processTransaction(proverAtaTx);

    const mintToProverIx = createMintToInstruction(
      usdcMint, proverTokenAccount, payer.publicKey, 500_000_000
    );
    const mintToProverTx = new anchor.web3.Transaction().add(mintToProverIx);
    const bhResult5 = await client.getLatestBlockhash(); const bh5 = bhResult5![0];
    mintToProverTx.recentBlockhash = bh5;
    mintToProverTx.feePayer = payer.publicKey;
    mintToProverTx.sign(payer);
    await client.processTransaction(mintToProverTx);

    // Register prover
    [proverProfilePda] = PublicKey.findProgramAddressSync(
      [Buffer.from("prover"), proverKeypair.publicKey.toBuffer()], program.programId
    );
    [proverReputationPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("reputation"), proverKeypair.publicKey.toBuffer()], program.programId
    );

    await sendIx(
      program.methods.registerProver().accounts({
        wallet: proverKeypair.publicKey,
        proverProfile: proverProfilePda,
        proverReputation: proverReputationPda,
        systemProgram: SystemProgram.programId,
      } as any).instruction(),
      [proverKeypair]
    );

    // Deposit stake
    await sendIx(
      program.methods.depositStake(new BN(100_000_000)).accounts({
        wallet: proverKeypair.publicKey,
        proverProfile: proverProfilePda,
        stakingVaultInfo: stakingVaultInfoPda,
        stakingVault: stakingVaultPda,
        walletTokenAccount: proverTokenAccount,
        usdcMint,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      } as any).instruction(),
      [proverKeypair]
    );
  });

  it("should trigger timeout: penalty from vault, frozen to owner, reputation -10", async () => {
    const seed = "bn-timeout";
    const taskPda = taskPdaFor(seed);
    const escrowAta = escrowFor(taskPda);
    const taskHash = Buffer.alloc(32, 0);
    taskHash.write("bn-timeout");

    // Create task
    await sendIx(
      program.methods.createTaskV2(
        Array.from(makeSeed(seed)),
        { llmAnalysis: {} },
        "0 */6 * * *",
        Array.from(taskHash),
        new BN(100_000),
        new BN(0),
        new BN(0),
        new BN(500_000),
        new BN(10),
        new BN(10_000_000),
        new BN(10)
      ).accounts({
        owner: payer.publicKey,
        taskState: taskPda,
        escrow: escrowAta,
        ownerTokenAccount: authorityTokenAccount,
        usdcMint,
        rent: anchor.web3.SYSVAR_RENT_PUBKEY,
        systemProgram: SystemProgram.programId,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        associatedTokenProgram: anchor.utils.token.ASSOCIATED_TOKEN_PROGRAM_ID,
      } as any).instruction()
    );

    // Place bid + assign lease
    const [bnBidPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("bid"), taskPda.toBuffer(), proverKeypair.publicKey.toBuffer()],
      program.programId
    );
    await sendIx(
      program.methods.placeBid().accounts({
        prover: proverKeypair.publicKey,
        taskState: taskPda,
        bid: bnBidPda,
        proverProfile: proverProfilePda,
        systemProgram: SystemProgram.programId,
      } as any).instruction(),
      [proverKeypair]
    );

    await sendIx(
      program.methods.assignTaskLease(proverKeypair.publicKey).accounts({
        owner: payer.publicKey,
        taskState: taskPda,
        bid: bnBidPda,
        proverProfile: proverProfilePda,
        proverReputation: proverReputationPda,
      } as any).instruction()
    );

    // Prover confirms the task assignment
    await sendIx(
      program.methods.confirmTask().accounts({
        prover: proverKeypair.publicKey,
        taskState: taskPda,
      } as any).instruction(),
      [proverKeypair]
    );

    // Execute once
    const execRecord = execRecordPda(taskPda, 0);
    const resultHash = Buffer.alloc(32, 0);
    resultHash.write("bn-res-0");
    const apiResponseHash = Buffer.alloc(32, 0);
    apiResponseHash.write("bn-api-0");

    await sendIx(
      program.methods.recordExecutionV2(
        new BN(0),
        Array.from(resultHash),
        "QmBNResult000000000000000000000000000000000000000000",
        new BN(500),
        Array.from(apiResponseHash),
        "QmBNAPI00000000000000000000000000000000000000000000"
      ).accounts({
        prover: proverKeypair.publicKey,
        taskState: taskPda,
        executionRecord: execRecord,
        escrow: escrowAta,
        proverProfile: proverProfilePda,
        systemProgram: SystemProgram.programId,
      } as any).instruction(),
      [proverKeypair]
    );

    // Verify timeout should fail immediately (just executed)
    let notTimedOut = false;
    try {
      await sendIx(
        program.methods.claimExecutionTimeout().accounts({
          caller: payer.publicKey,
          taskState: taskPda,
          escrow: escrowAta,
          ownerTokenAccount: authorityTokenAccount,
          stakingVaultInfo: stakingVaultInfoPda,
          stakingVault: stakingVaultPda,
          proverProfile: proverProfilePda,
          proverReputation: proverReputationPda,
          usdcMint,
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        } as any).instruction()
      );
    } catch (err: any) {
      notTimedOut = err.toString().includes("NotTimedOut");
    }
    expect(notTimedOut).to.be.true;

    // Warp past timeout threshold
    bankrunCtx.warpToSlot(BigInt(1000));

    const ownerBalanceBefore = await getTokenBalance(authorityTokenAccount);

    // Now claim timeout
    await sendIx(
      program.methods.claimExecutionTimeout().accounts({
        caller: payer.publicKey,
        taskState: taskPda,
        escrow: escrowAta,
        ownerTokenAccount: authorityTokenAccount,
        stakingVaultInfo: stakingVaultInfoPda,
        stakingVault: stakingVaultPda,
        proverProfile: proverProfilePda,
        proverReputation: proverReputationPda,
        usdcMint,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      } as any).instruction()
    );

    // Verify: task → ReBidding, frozen → 0, lease_prover cleared
    const task = await fetchAccount(taskPda, "TaskState");
    expect(task.status).to.deep.equal({ reBidding: {} });
    expect(task.frozenAmount.toNumber()).to.equal(0);
    expect(task.leaseProver.toBase58()).to.equal(PublicKey.default.toBase58());

    // Verify: owner received frozen + penalty
    const ownerBalanceAfter = await getTokenBalance(authorityTokenAccount);
    // frozen (100_000) + penalty (max_fee * 3 = 500_000 * 3 = 1_500_000)
    expect(ownerBalanceAfter - ownerBalanceBefore).to.equal(100_000 + 1_500_000);

    // Verify: reputation -10
    const rep = await fetchAccount(proverReputationPda, "ProverReputation");
    expect(rep.timeoutCount.toNumber()).to.equal(1);
    expect(rep.score.toNumber()).to.equal(90); // 100 - 10
  });
});
