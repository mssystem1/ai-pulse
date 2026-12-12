import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import { canonicalJson, parseStoredReport } from "./jobs.js";
import { MemoryJobStore, MemoryReportStore, VercelBlobReportStore, createPersistence, decodedJob, serializedJob, decryptReport, encryptReport, paymentIdempotencyKey, requestHash, runReceiptBoundOperation, verifyRecoveryToken, type PaymentReceipt, type ReportStoreDependencies } from "./jobs.js";

const receipt = (id = "receipt-1"): PaymentReceipt => ({
  id, provider: "mock", network: "eip155:196", chainId: 196, asset: "0x3333333333333333333333333333333333333333",
  amountAtomic: "30000", payer: "payment:owner", payee: "0x2222222222222222222222222222222222222222",
  authorizationId: "authorization", resourceUrl: "/resource", requestHash: "hash",
  verificationResult: "accepted_by_middleware", settlementResult: "settled",
  settlementMode: "synchronous_onchain", finality: { status: "facilitator_confirmed", scope: "l1" },
  createdAt: new Date(0).toISOString(),
  verifiedAt: new Date(0).toISOString(), settledAt: new Date(0).toISOString(),
});

describe("paid jobs and private reports", () => {
  it("serializes optional provider fields as valid JSON and reads legacy undefined values without modifying strings", () => {
    const source = { symbol: "USDG", twitterHandle: undefined, nested: { unknown: undefined }, items: [undefined, 1] };
    assert.deepEqual(JSON.parse(canonicalJson(source)), { symbol: "USDG", nested: {}, items: [null, 1] });
    assert.equal(canonicalJson({ b: 2, a: 1 }), '{"a":1,"b":2}');
    assert.deepEqual(parseStoredReport('{"twitterHandle":undefined,"description":"undefined is missing","nested":{"x":undefined}}'),
      { twitterHandle: null, description: "undefined is missing", nested: { x: null } });
    assert.throws(() => parseStoredReport('{"broken":}'));
  });
  it("preserves empty arrays through Redis cjson rewrites and hides the storage snapshot", async () => {
    const input = { primaryMarketId: "pm:fixture", additionalMarketIds: [], nested: { outcomes: [], scalar: 0.1234567890123456 }, lang: "en" };
    const { job } = await new MemoryJobStore().acquire({ idempotencyKey: "arrays", requestHash: requestHash(input), resourceUrl: "/prediction", network: "eip155:42161", mode: "prediction", tier: "standard", payer: "owner", input, maxRegenerationAttempts: 2 });
    const wire = serializedJob(job);
    const mutated = { ...wire, input: { ...input, additionalMarketIds: {}, nested: { outcomes: {}, scalar: 0.123456789 } } };
    assert.deepEqual(decodedJob(JSON.stringify(mutated)).input, input);
    assert.equal("_inputJson" in decodedJob(JSON.stringify(mutated)), false);
  });

  it("repairs legacy empty prediction arrays only when the original paid request hash matches", async () => {
    const input = { primaryMarketId: "pm:fixture", additionalMarketIds: [], lang: "en" };
    const { job } = await new MemoryJobStore().acquire({ idempotencyKey: "legacy", requestHash: requestHash(input), resourceUrl: "/prediction", network: "eip155:42161", mode: "prediction", tier: "standard", payer: "owner", input: { ...input, additionalMarketIds: {} }, maxRegenerationAttempts: 2 });
    assert.deepEqual(decodedJob(job).input, input);
    assert.deepEqual(decodedJob({ ...job, requestHash: "different" }).input, job.input);
    assert.deepEqual(decodedJob({ ...job, input: { ...input, additionalMarketIds: { invalid: true } } }).input, { ...input, additionalMarketIds: { invalid: true } });
    assert.deepEqual(decodedJob({ ...job, input: { ...job.input as object, _telegramDelivery: "private-capability" } }).input, { ...input, _telegramDelivery: "private-capability" });
  });
  it("separates Base and Arbitrum idempotency namespaces", () => {
    const common = {
      provider: "cdp", authorizationId: "nonce", payer: "0x1111111111111111111111111111111111111111",
      payee: "0x2222222222222222222222222222222222222222", amount: "30000",
      asset: "0x3333333333333333333333333333333333333333", resourceUrl: "/v1/analysis/prediction/standard",
      requestHash: requestHash({ primaryMarketId: "pm:1" }), mode: "prediction", tier: "standard",
    };
    assert.notEqual(
      paymentIdempotencyKey({ ...common, network: "eip155:8453" }),
      paymentIdempotencyKey({ ...common, network: "eip155:42161" }),
    );
  });

  it("returns one job for repeated payment authorization", async () => {
    const store = new MemoryJobStore();
    const input = {
      idempotencyKey: "same", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:8453", mode: "prediction" as const, tier: "standard" as const,
      payer: "0x1111111111111111111111111111111111111111", maxRegenerationAttempts: 2,
    };
    const first = await store.acquire(input);
    const replay = await store.acquire(input);
    assert.equal(first.created, true);
    assert.equal(replay.created, false);
    assert.equal(replay.job.id, first.job.id);
  });

  it("grants exactly two receipt-bound regenerations then requires reconciliation", async () => {
    const store = new MemoryJobStore();
    const { job } = await store.acquire({
      idempotencyKey: "regen", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:196", mode: "fused", tier: "premium",
      payer: "0x1111111111111111111111111111111111111111", maxRegenerationAttempts: 2,
    });
    await store.bindReceipt(job.id, receipt());
    assert.equal((await store.grantRegeneration(job.id)).regenerationAttempts, 1);
    assert.equal((await store.grantRegeneration(job.id)).regenerationAttempts, 2);
    assert.equal((await store.grantRegeneration(job.id)).stage, "manual_reconciliation");
  });

  it("protects job recovery with an opaque token and stores a normalized receipt", async () => {
    const store = new MemoryJobStore();
    const acquired = await store.acquire({
      idempotencyKey: "recovery", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:196", mode: "prediction", tier: "standard",
      payer: "payment:owner", maxRegenerationAttempts: 2,
    });
    assert.ok(acquired.recoveryToken);
    assert.equal(verifyRecoveryToken(acquired.job, acquired.recoveryToken!), true);
    assert.equal(verifyRecoveryToken(acquired.job, "wrong"), false);
    const bound = await store.bindReceipt(acquired.job.id, receipt());
    assert.equal(bound.receipt?.provider, "mock");
    assert.equal(bound.receipt?.amountAtomic, "30000");
  });

  it("atomically binds the settlement receipt before making a job claimable", async () => {
    const store = new MemoryJobStore();
    const acquired = await store.acquire({
      idempotencyKey: "atomic-queue", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:196", mode: "spot", tier: "standard", payer: "payment:owner",
      input: { instId: "BTC-USDT" }, networkKey: "xlayer", requesterIp: "127.0.0.1",
      maxRegenerationAttempts: 2,
    });
    assert.equal(await store.claim("worker", 30), null);
    await store.bindReceiptAndEnqueue(acquired.job.id, receipt());
    const claimed = await store.claim("worker", 30);
    assert.equal(claimed?.receipt?.settlementResult, "settled");
    assert.deepEqual(claimed?.input, { instId: "BTC-USDT" });
  });

  it("only the lease owner can extend active work", async () => {
    const store = new MemoryJobStore();
    const acquired = await store.acquire({
      idempotencyKey: "lease-owner", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:196", mode: "spot", tier: "standard", payer: "payment:owner",
      maxRegenerationAttempts: 2,
    });
    await store.bindReceiptAndEnqueue(acquired.job.id, receipt());
    await store.claim("owner", 1);
    assert.equal(await store.extendLease(acquired.job.id, "intruder", 30), false);
    assert.equal(await store.extendLease(acquired.job.id, "owner", 30), true);
  });

  it("adds report reconciliation metadata to the bound receipt", async () => {
    const store = new MemoryJobStore();
    const { job } = await store.acquire({
      idempotencyKey: "receipt-report", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:196", mode: "prediction", tier: "standard",
      payer: "0x1111111111111111111111111111111111111111", maxRegenerationAttempts: 2,
    });
    await store.bindReceipt(job.id, receipt());
    const completed = await store.attachReport(job.id, "report-1");
    assert.equal(completed.receipt?.reportId, "report-1");
    assert.ok(completed.receipt?.completedAt);
  });

  it("normalizes post-settlement deliverable failures into the receipt", async () => {
    const store = new MemoryJobStore();
    const { job } = await store.acquire({
      idempotencyKey: "receipt-failure", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:196", mode: "fused", tier: "premium",
      payer: "0x1111111111111111111111111111111111111111", maxRegenerationAttempts: 2,
    });
    await store.bindReceipt(job.id, receipt());
    const failed = await store.transition(job.id, "failed_retriable", "provider unavailable");
    assert.deepEqual(failed.receipt?.failureState, {
      stage: "failed_retriable", detail: "provider unavailable", at: failed.updatedAt,
    });
  });

  it("refuses regeneration without a settled receipt", async () => {
    const store = new MemoryJobStore();
    const { job } = await store.acquire({
      idempotencyKey: "unsettled", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:196", mode: "prediction", tier: "standard",
      payer: "payment:owner", maxRegenerationAttempts: 2,
    });
    await assert.rejects(() => store.grantRegeneration(job.id), /settled payment receipt/);
  });

  it("regenerates a failed deliverable twice without creating another payment", async () => {
    const store = new MemoryJobStore();
    const acquired = await store.acquire({
      idempotencyKey: "automatic-regen", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:8453", mode: "fused", tier: "standard",
      payer: "payment:owner", maxRegenerationAttempts: 2,
    });
    await store.bindReceipt(acquired.job.id, receipt("one-settlement"));
    let calls = 0;
    const result = await runReceiptBoundOperation(store, acquired.job.id, 2, async () => {
      calls += 1;
      if (calls < 3) throw new Error(`temporary-${calls}`);
      return "delivered";
    });
    assert.equal(result, "delivered");
    assert.equal(calls, 3);
    const job = await store.get(acquired.job.id);
    assert.equal(job?.receiptId, "one-settlement");
    assert.equal(job?.regenerationAttempts, 2);
    assert.equal(job?.events.filter((event) => event.stage === "retrying_analysis").length, 2);
    assert.equal(job?.events.some((event) => event.stage === "failed_retriable"), false);
  });

  it("keeps a timed-out model attempt recoverable by the same worker and receipt", async () => {
    const store = new MemoryJobStore();
    const { job } = await store.acquire({
      idempotencyKey: "timed-out-report", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:8453", mode: "spot", tier: "premium", payer: "owner", maxRegenerationAttempts: 2,
    });
    await store.bindReceiptAndEnqueue(job.id, receipt("one-settlement"));
    await store.claim("own-worker", 60);
    const timeout = new DOMException("provider deadline", "TimeoutError");
    let operations = 0;
    await assert.rejects(runReceiptBoundOperation(store, job.id, 2, async () => {
      operations++;
      throw timeout;
    }, undefined, "other-worker"), /lease lost/);
    assert.equal(operations, 1);
    assert.equal((await store.get(job.id))?.regenerationAttempts, 0);
    const result = await runReceiptBoundOperation(store, job.id, 2, async previous => {
      if (previous === undefined) throw timeout;
      assert.equal(previous, timeout);
      const snapshot = await store.get(job.id);
      assert.equal(snapshot?.stage, "retrying_analysis");
      assert.equal(snapshot?.events.at(-1)?.detail, "AI provider timeout");
      assert.equal(snapshot?.receiptId, "one-settlement");
      return "report";
    }, undefined, "own-worker");
    assert.equal(result, "report");
  });

  it("does not regenerate a failed deliverable before settlement", async () => {
    const store = new MemoryJobStore();
    const acquired = await store.acquire({
      idempotencyKey: "automatic-unsettled", requestHash: "hash", resourceUrl: "/resource",
      network: "eip155:42161", mode: "prediction", tier: "premium",
      payer: "payment:owner", maxRegenerationAttempts: 2,
    });
    let calls = 0;
    await assert.rejects(() => runReceiptBoundOperation(store, acquired.job.id, 2, async () => {
      calls += 1;
      throw new Error("generation failed");
    }), /settled payment receipt/);
    assert.equal(calls, 1);
  });

  it("shutdown cancellation does not consume a regeneration or start another model call", async () => {
    const store=new MemoryJobStore(),{job}=await store.acquire({idempotencyKey:"cancel",requestHash:"hash",resourceUrl:"/resource",network:"eip155:8453",mode:"spot",tier:"premium",payer:"owner",maxRegenerationAttempts:2});
    await store.bindReceipt(job.id,receipt());const controller=new AbortController();let calls=0;
    await assert.rejects(runReceiptBoundOperation(store,job.id,2,async()=>{calls++;controller.abort(new Error("shutdown"));throw controller.signal.reason;},controller.signal),/shutdown/);
    assert.equal(calls,1);assert.equal((await store.get(job.id))?.regenerationAttempts,0);
  });

  it("stores reports privately with integrity metadata", async () => {
    const store = new MemoryReportStore();
    const record = await store.save("0xABC", { answer: 42 });
    assert.equal(record.visibility, "private");
    assert.equal(record.ownerWallet, "0xabc");
    assert.equal(record.checksum.length, 64);
    assert.deepEqual(await store.read(record), { answer: 42 });
    assert.deepEqual(await store.get(record.id), record);
  });

  it("encrypts public-store report payloads with authenticated AES-256-GCM", () => {
    const key = randomBytes(32).toString("base64url");
    const plaintext = JSON.stringify({ private: "report" });
    const encrypted = encryptReport(plaintext, key);
    assert.equal(encrypted.includes("report"), false);
    assert.equal(decryptReport(encrypted, key), plaintext);
    const envelope = JSON.parse(encrypted) as { ciphertext: string };
    envelope.ciphertext = `${envelope.ciphertext.startsWith("A") ? "B" : "A"}${envelope.ciphertext.slice(1)}`;
    assert.throws(() => decryptReport(JSON.stringify(envelope), key));
  });

  it("retains a paid report privately in KV when Blob persistence fails", async () => {
    const values = new Map<string, unknown>();
    const redis = {
      async get<T>(key: string) { return (values.get(key) as T | undefined) ?? null; },
      async set(key: string, value: unknown) { values.set(key, value); return "OK"; },
      async del(key: string) { return values.delete(key) ? 1 : 0; },
    } as unknown as NonNullable<ReportStoreDependencies["redis"]>;
    const originalWarn = console.warn;
    console.warn = () => undefined;
    try {
      const store = new VercelBlobReportStore(
        "blob-token", "", "", 3_600, "test", "public", randomBytes(32).toString("base64url"),
        { redis, putBlob: async () => { throw new Error("Blob access mode mismatch"); } },
      );
      const record = await store.save("0xABC", { paid: true, answer: 42 });
      assert.match(record.blobPath, /^kv-report:/);
      assert.deepEqual(await store.get(record.id), record);
      assert.deepEqual(await store.read(record), { answer: 42, paid: true });
    } finally {
      console.warn = originalWarn;
    }
  });

  it("creates opaque revocable report shares", async () => {
    const store = new MemoryReportStore();
    const record = await store.save("payment:owner", { answer: 42 });
    const share = await store.createShare(record.id);
    assert.ok(share.token.length > 60);
    assert.equal((await store.resolveShare(share.token))?.id, record.id);
    assert.equal(await store.revokeShare(share.token), true);
    assert.equal(await store.resolveShare(share.token), null);
  });

  it("selects explicit local persistence providers", () => {
    const persistence = createPersistence({
      QUEUE_PROVIDER: "memory", STORAGE_PROVIDER: "memory", KV_REST_API_URL: "",
      KV_REST_API_TOKEN: "", BLOB_READ_WRITE_TOKEN: "", JOB_STAGE_RETENTION_DAYS: 30, REPORT_RETENTION_DAYS: 90,
    });
    assert.ok(persistence.jobs instanceof MemoryJobStore);
    assert.ok(persistence.reports instanceof MemoryReportStore);
  });
});
