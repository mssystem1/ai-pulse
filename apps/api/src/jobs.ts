import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { StoreRedis as Redis } from "./storeRedis.js";
import { put as putBlob } from "@vercel/blob";

export const JOB_STAGES = [
  "payment_authorized", "payment_verified", "payment_settled", "fetching_context",
  "calculating_features", "generating_analysis", "retrying_analysis", "enriching_report", "validating_report", "saving_report", "completed",
  "completed_partial", "failed_retriable", "failed_terminal", "manual_reconciliation",
] as const;

export type JobStage = (typeof JOB_STAGES)[number];

export type JobEvent = Readonly<{ stage: JobStage; at: string; detail?: string }>;

export type PaymentReceipt = Readonly<{
  id: string; provider: string; network: string; chainId: number; asset: string; amountAtomic: string;
  payer: string; payee: string; authorizationId: string; resourceUrl: string;
  requestHash: string; verificationResult: "accepted_by_middleware"; settlementResult: "settled";
  settlementMode: "synchronous_onchain" | "gateway_batch" | "mock" | "telegram_stars";
  finality: Readonly<{
    status: "facilitator_confirmed" | "receipt_verified" | "gateway_batch_accepted" | "simulated" | "telegram_confirmed";
    scope: "l1" | "l2" | "gateway" | "mock" | "telegram";
    parentChainStatus?: "unknown";
  }>;
  settlementTx?: string; complimentary?:true; createdAt: string; verifiedAt: string; settledAt: string;
  reportId?: string; completedAt?: string;
  failureState?: Readonly<{ stage: "failed_retriable" | "failed_terminal" | "manual_reconciliation"; detail?: string; at: string }>;
}>;

export type AnalysisJob = Readonly<{
  id: string;
  idempotencyKey: string;
  requestHash: string;
  resourceUrl: string;
  network: string;
  mode: "spot" | "prediction" | "fused" | "divergence" | "event-risk" | "risk";
  tier: "standard" | "premium" | null;
  payer: string;
  /** Validated request data required to resume work after a process restart. */
  input: unknown;
  networkKey: "xlayer" | "base" | "arbitrum" | "arc" | "robinhood" | "arc-testnet";
  requesterIp: string;
  stage: JobStage;
  events: readonly JobEvent[];
  reportId: string | null;
  receiptId: string | null;
  receipt: PaymentReceipt | null;
  recoveryTokenHash: string;
  regenerationAttempts: number;
  maxRegenerationAttempts: number;
  createdAt: string;
  updatedAt: string;
}>;

export type StoredReport = Readonly<{
  id: string;
  ownerWallet: string;
  visibility: "private" | "public";
  blobPath: string;
  checksum: string;
  createdAt: string;
}>;

type EncryptedReportEnvelope = { v: 1; alg: "A256GCM"; iv: string; tag: string; ciphertext: string };
export function encryptReport(plaintext: string, base64urlKey: string): string {
  const key = Buffer.from(base64urlKey, "base64url");
  if (key.length !== 32) throw new Error("Report encryption key must be exactly 32 bytes");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return JSON.stringify({ v: 1, alg: "A256GCM", iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), ciphertext: ciphertext.toString("base64url") } satisfies EncryptedReportEnvelope);
}
export function decryptReport(envelopeJson: string, base64urlKey: string): string {
  const key = Buffer.from(base64urlKey, "base64url");
  const envelope = JSON.parse(envelopeJson) as EncryptedReportEnvelope;
  if (key.length !== 32 || envelope.v !== 1 || envelope.alg !== "A256GCM") throw new Error("Unsupported encrypted report envelope");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64url"));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64url")), decipher.final()]).toString("utf8");
}

type JobCreateRequired = Omit<AnalysisJob, "id" | "stage" | "events" | "reportId" | "receiptId" | "receipt" | "recoveryTokenHash" | "regenerationAttempts" | "createdAt" | "updatedAt" | "input" | "networkKey" | "requesterIp">;
export type JobCreateInput = JobCreateRequired & Partial<Pick<AnalysisJob, "input" | "networkKey" | "requesterIp">>;
type AutomaticRegeneration = { detail: string; workerId?: string };

export interface JobStore {
  acquire(input: JobCreateInput): Promise<{ job: AnalysisJob; created: boolean; recoveryToken?: string }>;
  get(jobId: string): Promise<AnalysisJob | null>;
  listByPayer(payer: string, networkKey: AnalysisJob["networkKey"], limit?: number): Promise<AnalysisJob[]>;
  transition(jobId: string, stage: JobStage, detail?: string, workerId?: string): Promise<AnalysisJob>;
  bindReceipt(jobId: string, receipt: PaymentReceipt): Promise<AnalysisJob>;
  bindReceiptAndEnqueue(jobId: string, receipt: PaymentReceipt): Promise<AnalysisJob>;
  attachReport(jobId: string, reportId: string, partial?: boolean, workerId?: string): Promise<AnalysisJob>;
  grantRegeneration(jobId: string, retry?: AutomaticRegeneration): Promise<AnalysisJob>;
  enqueue(jobId: string): Promise<void>;
  claim(workerId: string, leaseSeconds: number): Promise<AnalysisJob | null>;
  ack(jobId: string, workerId: string): Promise<void>;
  extendLease(jobId: string, workerId: string, leaseSeconds: number): Promise<boolean>;
  requeue(jobId: string, workerId: string, delaySeconds?: number): Promise<void>;
  recoverExpired(): Promise<number>;
  queueStats(): Promise<{ ready: number; leased: number }>;
}

/**
 * Retry only the deliverable generation step against the already-settled job.
 * Every retry is persisted and requires a bound receipt; payment is never run
 * again. The caller owns the final terminal transition and response policy.
 */
export async function runReceiptBoundOperation<T>(
  store: JobStore,
  jobId: string,
  maxRegenerationAttempts: number,
  operation: (previousError?: unknown) => Promise<T>,
  signal?: AbortSignal,
  workerId?: string,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRegenerationAttempts; attempt += 1) {
    try {
      signal?.throwIfAborted();
      return await operation(lastError);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Error && error.message === "Report worker lease lost") throw error;
      lastError = error;
      if (attempt >= maxRegenerationAttempts) break;
      const timeout = error instanceof Error && error.name === "TimeoutError";
      const regenerated = await store.grantRegeneration(jobId, {
        detail: timeout ? "AI provider timeout" : "AI generation failed",
        workerId,
      });
      if (regenerated.stage === "manual_reconciliation") throw error;
    }
  }
  throw lastError;
}

function nowIso(): string { return new Date().toISOString(); }

function tokenHash(token: string): string { return createHash("sha256").update(`pulse-job-recovery-v1\0${token}`).digest("hex"); }
export function verifyRecoveryToken(job: AnalysisJob, token: string): boolean {
  if (!token) return false;
  const actual = Buffer.from(tokenHash(token), "hex");
  const expected = Buffer.from(job.recoveryTokenHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function newJob(input: JobCreateInput): { job: AnalysisJob; recoveryToken: string } {
  const now = nowIso();
  const recoveryToken = randomBytes(32).toString("base64url");
  const job = Object.freeze({
    ...input,
    input: input.input ?? null,
    networkKey: input.networkKey ?? "xlayer",
    requesterIp: input.requesterIp ?? "unknown",
    id: randomUUID(),
    stage: "payment_authorized" as const,
    events: Object.freeze([{ stage: "payment_authorized" as const, at: now }]),
    reportId: null,
    receiptId: null,
    receipt: null,
    recoveryTokenHash: tokenHash(recoveryToken),
    regenerationAttempts: 0,
    createdAt: now,
    updatedAt: now,
  });
  return { job, recoveryToken };
}

/** Redis Lua cjson cannot preserve empty JSON arrays. Keep immutable request JSON opaque. */
export function serializedJob(job: AnalysisJob) {
  return { ...job, _inputJson: JSON.stringify(job.input) };
}

export function decodedJob(value: string | AnalysisJob): AnalysisJob {
  const stored = (typeof value === "string" ? JSON.parse(value) : value) as AnalysisJob & { _inputJson?: string };
  const { _inputJson, ...job } = stored;
  if (typeof _inputJson === "string") return Object.freeze({ ...job, input: JSON.parse(_inputJson) });
  // Repair the known legacy [] -> {} corruption only when the reconstructed
  // original request matches its payment-bound hash. Never guess new inputs.
  if (job.mode === "prediction" && job.input && typeof job.input === "object" && !Array.isArray(job.input)) {
    const input = job.input as Record<string, unknown>;
    const ids = input.additionalMarketIds;
    if (ids && typeof ids === "object" && !Array.isArray(ids) && Object.keys(ids).length === 0) {
      const repaired = { ...input, additionalMarketIds: [] };
      const { _telegramDelivery, ...originalRequest } = repaired as Record<string, unknown>;
      if (requestHash(originalRequest) === job.requestHash) return Object.freeze({ ...job, input: repaired });
    }
  }
  return Object.freeze(job);
}

export function canonicalJson(value: unknown): string {
  // Apply JSON semantics first: omit undefined object fields, use null in
  // arrays, and honor toJSON. Interpolating undefined produced invalid reports
  // that uploaded successfully but could never be read back from Blob.
  const json = JSON.stringify(value);
  const render = (item: unknown): string => Array.isArray(item) ? `[${item.map(render).join(",")}]`
    : item && typeof item === "object" ? `{${Object.entries(item).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, nested]) => `${JSON.stringify(key)}:${render(nested)}`).join(",")}}` : JSON.stringify(item);
  return json === undefined ? "null" : render(JSON.parse(json));
}

/** Read-only compatibility for checksum-verified historical payloads written by
 * the former serializer. Replace bare undefined only, never text inside strings.
 * Unknown values become null; do not rewrite the source Blob/checksum. */
export function parseStoredReport(payload: string): unknown {
  try { return JSON.parse(payload); } catch {
    const repaired = payload.replace(/"(?:[^"\\]|\\.)*"|\bundefined\b/g, token => token === "undefined" ? "null" : token);
    if (repaired === payload) throw new Error("Stored report JSON is invalid");
    return JSON.parse(repaired);
  }
}

export function requestHash(body: unknown): string {
  return createHash("sha256").update(canonicalJson(body)).digest("hex");
}

export function paymentIdempotencyKey(input: {
  network: string; provider: string; authorizationId: string; payer: string; payee: string;
  amount: string; asset: string; resourceUrl: string; requestHash: string;
  mode: string; tier: string | null;
}): string {
  return createHash("sha256").update([
    "pulse-payment-v1", input.network, input.provider, input.authorizationId,
    input.payer.toLowerCase(), input.payee.toLowerCase(), input.amount,
    input.asset.toLowerCase(), input.resourceUrl, input.requestHash, input.mode, input.tier || "none",
  ].join("\0")).digest("hex");
}

export class MemoryJobStore implements JobStore {
  private jobs = new Map<string, AnalysisJob>();
  private idempotency = new Map<string, string>();
  private ready = new Map<string, number>();
  private leased = new Map<string, { workerId: string; expiresAt: number }>();

  async acquire(input: JobCreateInput) {
    const existingId = this.idempotency.get(input.idempotencyKey);
    if (existingId) return { job: this.jobs.get(existingId)!, created: false };
    const { job, recoveryToken } = newJob(input);
    this.jobs.set(job.id, job);
    this.idempotency.set(job.idempotencyKey, job.id);
    return { job, created: true, recoveryToken };
  }

  async get(jobId: string) { return this.jobs.get(jobId) || null; }

  async listByPayer(payer: string, networkKey: AnalysisJob["networkKey"], limit = 30) {
    return [...this.jobs.values()].filter((job) => job.payer.toLowerCase() === payer.toLowerCase() && job.networkKey === networkKey)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, limit);
  }

  async transition(jobId: string, stage: JobStage, detail?: string, workerId?: string) {
    const current = this.jobs.get(jobId);
    if (!current) throw new Error("Job not found");
    if (current.reportId) return current;
    if (workerId && (this.leased.get(jobId)?.workerId !== workerId || this.leased.get(jobId)!.expiresAt <= Date.now())) throw new Error("Report worker lease lost");
    const at = nowIso();
    const failureStage = stage === "failed_retriable" || stage === "failed_terminal" || stage === "manual_reconciliation";
    const receipt = current.receipt && failureStage
      ? Object.freeze({ ...current.receipt, failureState: Object.freeze({ stage, ...(detail ? { detail } : {}), at }) })
      : current.receipt;
    const next = Object.freeze({
      ...current, stage, receipt, updatedAt: at,
      events: Object.freeze([...current.events, Object.freeze({ stage, at, ...(detail ? { detail } : {}) })]),
    });
    this.jobs.set(jobId, next);
    return next;
  }

  async attachReport(jobId: string, reportId: string, partial = false, workerId?: string) {
    const current = this.jobs.get(jobId);
    if (!current) throw new Error("Job not found");
    if (current.reportId) return current;
    if (workerId && (this.leased.get(jobId)?.workerId !== workerId || this.leased.get(jobId)!.expiresAt <= Date.now())) throw new Error("Report worker lease lost");
    const completedAt = nowIso();
    const stage = partial ? "completed_partial" as const : "completed" as const;
    const receipt = current.receipt ? Object.freeze({ ...current.receipt, reportId, completedAt }) : null;
    const next = Object.freeze({
      ...current, reportId, receipt, stage, updatedAt: completedAt,
      events: Object.freeze([...current.events, Object.freeze({ stage, at: completedAt })]),
    });
    this.jobs.set(jobId, next);
    return next;
  }

  async bindReceipt(jobId: string, receipt: PaymentReceipt) {
    const current = this.jobs.get(jobId);
    if (!current) throw new Error("Job not found");
    if (!receipt.id.trim()) throw new Error("Settlement receipt ID required");
    const next = Object.freeze({ ...current, receiptId: receipt.id, receipt });
    this.jobs.set(jobId, next);
    return next;
  }

  async bindReceiptAndEnqueue(jobId: string, receipt: PaymentReceipt) {
    const job = await this.bindReceipt(jobId, receipt);
    this.ready.set(jobId, Date.now());
    return job;
  }

  async grantRegeneration(jobId: string, retry?: AutomaticRegeneration) {
    const current = this.jobs.get(jobId);
    if (!current) throw new Error("Job not found");
    const lease = this.leased.get(jobId);
    if (retry?.workerId && (lease?.workerId !== retry.workerId || lease.expiresAt <= Date.now())) throw new Error("Report worker lease lost");
    if (!current.receiptId || current.receipt?.settlementResult !== "settled") throw new Error("A settled payment receipt must be bound before regeneration");
    if (current.regenerationAttempts >= current.maxRegenerationAttempts) {
      return this.transition(jobId, "manual_reconciliation", "regeneration attempts exhausted", retry?.workerId);
    }
    const next = Object.freeze({ ...current, regenerationAttempts: current.regenerationAttempts + 1 });
    this.jobs.set(jobId, next);
    return this.transition(jobId, retry ? "retrying_analysis" : "fetching_context", retry?.detail ?? "receipt-bound regeneration", retry?.workerId);
  }

  async enqueue(jobId: string) {
    if (!this.jobs.has(jobId)) throw new Error("Job not found");
    this.ready.set(jobId, Date.now());
  }

  async claim(workerId: string, leaseSeconds: number) {
    await this.recoverExpired();
    const candidate = [...this.ready.entries()].filter(([, at]) => at <= Date.now()).sort((a, b) => a[1] - b[1])[0];
    if (!candidate) return null;
    this.ready.delete(candidate[0]);
    this.leased.set(candidate[0], { workerId, expiresAt: Date.now() + leaseSeconds * 1000 });
    return this.jobs.get(candidate[0]) || null;
  }

  async ack(jobId: string, workerId: string) {
    if (this.leased.get(jobId)?.workerId === workerId) this.leased.delete(jobId);
  }

  async extendLease(jobId: string, workerId: string, leaseSeconds: number) {
    const lease = this.leased.get(jobId);
    if (!lease || lease.workerId !== workerId || lease.expiresAt <= Date.now()) return false;
    this.leased.set(jobId, { workerId, expiresAt: Date.now() + leaseSeconds * 1000 });
    return true;
  }

  async requeue(jobId: string, workerId: string, delaySeconds = 0) {
    if (this.leased.get(jobId)?.workerId !== workerId) return;
    this.leased.delete(jobId);
    this.ready.set(jobId, Date.now() + delaySeconds * 1000);
  }

  async recoverExpired() {
    let recovered = 0;
    for (const [jobId, lease] of this.leased) {
      if (lease.expiresAt <= Date.now()) {
        this.leased.delete(jobId); this.ready.set(jobId, Date.now()); recovered += 1;
      }
    }
    return recovered;
  }

  async queueStats() { return { ready: this.ready.size, leased: this.leased.size }; }
}

export class RedisJobStore implements JobStore {
  private redis: Redis;
  constructor(url: string, token: string, private retentionSeconds = 15_552_000, private namespace = "pulse") {
    this.redis = new Redis(url, token);
  }
  private jobKey(id: string) { return `${this.namespace}:job:${id}`; }
  private idemKey(id: string) { return `${this.namespace}:idem:${id}`; }
  private payerJobsKey(payer: string) { return `${this.namespace}:payer-jobs:${createHash("sha256").update(payer.toLowerCase()).digest("hex").slice(0, 32)}`; }
  private get readyKey() { return `${this.namespace}:jobs:ready`; }
  private get leasedKey() { return `${this.namespace}:jobs:leased`; }
  private leaseOwnerKey(id: string) { return `${this.namespace}:job-lease:${id}`; }

  async acquire(input: JobCreateInput) {
    const { job, recoveryToken } = newJob(input);
    const result = await this.redis.eval<[string, string, string], string>(
      "local e=redis.call('GET',KEYS[1]); if e then return e end; redis.call('SET',KEYS[2],ARGV[1],'EX',ARGV[2]); redis.call('SET',KEYS[1],ARGV[3],'EX',ARGV[2]); return ARGV[3]",
      [this.idemKey(input.idempotencyKey), this.jobKey(job.id)],
      [JSON.stringify(serializedJob(job)), String(this.retentionSeconds), job.id],
    );
    if (result !== job.id) {
      const existing = await this.get(result);
      if (!existing) throw new Error("Idempotency record references a missing job");
      await this.indexPayerJob(existing);
      return { job: existing, created: false };
    }
    await this.indexPayerJob(job);
    return { job, created: true, recoveryToken };
  }

  async get(jobId: string) {
    const job = await this.redis.get<AnalysisJob>(this.jobKey(jobId));
    return job ? decodedJob(job) : null;
  }

  private async indexPayerJob(job: AnalysisJob) {
    const key = this.payerJobsKey(job.payer);
    await this.redis.zadd(key, { score: Date.parse(job.createdAt), member: job.id });
    await this.redis.expire(key, this.retentionSeconds);
  }

  async listByPayer(payer: string, networkKey: AnalysisJob["networkKey"], limit = 30) {
    const indexKey = this.payerJobsKey(payer);
    const indexedIds = await this.redis.zrange<string[]>(indexKey, 0, Math.max(limit * 3, 60) - 1, { rev: true });
    let jobs = (await Promise.all(indexedIds.map((id) => this.get(id)))).filter((job): job is AnalysisJob => Boolean(job));
    if (!jobs.length) {
      let cursor = "0";
      const discovered: AnalysisJob[] = [];
      for (let page = 0; page < 25; page += 1) {
        const scanResult: [string, string[]] = await this.redis.scan(cursor, { match: `${this.namespace}:job:*`, count: 200 });
        const nextCursor: string = scanResult[0];
        const keys: string[] = scanResult[1];
        const rows = (await Promise.all(keys.map((key) => this.redis.get<AnalysisJob>(key)))).filter((item): item is AnalysisJob => Boolean(item)).map(decodedJob);
        for (const item of rows) if (item.payer.toLowerCase() === payer.toLowerCase()) { discovered.push(item); await this.indexPayerJob(item); }
        cursor = nextCursor;
        if (String(cursor) === "0") break;
      }
      jobs = discovered;
    }
    return jobs.filter((job) => job.payer.toLowerCase() === payer.toLowerCase() && job.networkKey === networkKey)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, limit);
  }

  private async save(job: AnalysisJob) {
    await this.redis.set(this.jobKey(job.id), serializedJob(job), { ex: this.retentionSeconds });
    return job;
  }

  async transition(jobId: string, stage: JobStage, detail?: string, workerId?: string) {
    const at = nowIso();
    const encoded = await this.redis.eval<string[], string | AnalysisJob>(
      "local raw=redis.call('GET',KEYS[1]); if not raw then return redis.error_reply('Job not found') end; local j=cjson.decode(raw); if j.reportId and j.reportId~=cjson.null then return raw end; if ARGV[3]~='' and redis.call('GET',KEYS[2])~=ARGV[3] then return redis.error_reply('Report worker lease lost') end; local e=cjson.decode(ARGV[1]); j.stage=e.stage; j.updatedAt=e.at; if (e.stage=='failed_retriable' or e.stage=='failed_terminal' or e.stage=='manual_reconciliation') and j.receipt and j.receipt~=cjson.null then j.receipt.failureState=e end; table.insert(j.events,e); local out=cjson.encode(j); redis.call('SET',KEYS[1],out,'EX',ARGV[2]); return out",
      [this.jobKey(jobId), this.leaseOwnerKey(jobId)],
      [JSON.stringify({stage,at,...(detail?{detail}:{})}), String(this.retentionSeconds), workerId || ""],
    );
    return decodedJob(encoded);
  }

  async attachReport(jobId: string, reportId: string, partial = false, workerId?: string) {
    const completedAt = nowIso();
    const stage = partial ? "completed_partial" : "completed";
    const encoded = await this.redis.eval<string[], string | AnalysisJob>(
      "local raw=redis.call('GET',KEYS[1]); if not raw then return redis.error_reply('Job not found') end; local j=cjson.decode(raw); if j.reportId and j.reportId~=cjson.null then return raw end; if ARGV[5]~='' and redis.call('GET',KEYS[2])~=ARGV[5] then return redis.error_reply('Report worker lease lost') end; j.reportId=ARGV[1]; j.stage=ARGV[2]; j.updatedAt=ARGV[3]; if j.receipt and j.receipt~=cjson.null then j.receipt.reportId=ARGV[1]; j.receipt.completedAt=ARGV[3] end; table.insert(j.events,{stage=ARGV[2],at=ARGV[3]}); local out=cjson.encode(j); redis.call('SET',KEYS[1],out,'EX',ARGV[4]); return out",
      [this.jobKey(jobId), this.leaseOwnerKey(jobId)], [reportId, stage, completedAt, String(this.retentionSeconds), workerId || ""],
    );
    return decodedJob(encoded);
  }

  async bindReceipt(jobId: string, receipt: PaymentReceipt) {
    const current = await this.get(jobId);
    if (!current) throw new Error("Job not found");
    if (!receipt.id.trim()) throw new Error("Settlement receipt ID required");
    return this.save(Object.freeze({ ...current, receiptId: receipt.id, receipt }));
  }

  async bindReceiptAndEnqueue(jobId: string, receipt: PaymentReceipt) {
    if (!receipt.id.trim()) throw new Error("Settlement receipt ID required");
    const at = Date.now();
    const encoded = await this.redis.eval<[string, string, string, string], string | AnalysisJob>(
      "local raw=redis.call('GET',KEYS[1]); if not raw then return redis.error_reply('Job not found') end; local j=cjson.decode(raw); local r=cjson.decode(ARGV[1]); j.receiptId=r.id; j.receipt=r; local out=cjson.encode(j); redis.call('SET',KEYS[1],out,'EX',ARGV[2]); redis.call('ZADD',KEYS[2],ARGV[3],ARGV[4]); return out",
      [this.jobKey(jobId), this.readyKey],
      [JSON.stringify(receipt), String(this.retentionSeconds), String(at), jobId],
    );
    return decodedJob(encoded);
  }

  async grantRegeneration(jobId: string, retry?: AutomaticRegeneration) {
    const at = nowIso();
    const encoded = await this.redis.eval<string[], string | AnalysisJob>(
      "local raw=redis.call('GET',KEYS[1]); if not raw then return redis.error_reply('Job not found') end; if ARGV[5]~='' and redis.call('GET',KEYS[2])~=ARGV[5] then return redis.error_reply('Report worker lease lost') end; local j=cjson.decode(raw); if not j.receiptId or j.receiptId==cjson.null or not j.receipt or j.receipt==cjson.null or j.receipt.settlementResult~='settled' then return redis.error_reply('A settled payment receipt must be bound before regeneration') end; local detail; if j.regenerationAttempts>=j.maxRegenerationAttempts then j.stage='manual_reconciliation'; detail='regeneration attempts exhausted'; j.receipt.failureState={stage=j.stage,detail=detail,at=ARGV[1]} else j.regenerationAttempts=j.regenerationAttempts+1; j.stage=ARGV[3]; detail=ARGV[4] end; j.updatedAt=ARGV[1]; table.insert(j.events,{stage=j.stage,at=ARGV[1],detail=detail}); local out=cjson.encode(j); redis.call('SET',KEYS[1],out,'EX',ARGV[2]); return out",
      [this.jobKey(jobId), this.leaseOwnerKey(jobId)], [at, String(this.retentionSeconds), retry ? "retrying_analysis" : "fetching_context", retry?.detail ?? "receipt-bound regeneration", retry?.workerId ?? ""],
    );
    return decodedJob(encoded);
  }

  async enqueue(jobId: string) {
    if (!await this.get(jobId)) throw new Error("Job not found");
    await this.redis.zadd(this.readyKey, { score: Date.now(), member: jobId });
  }

  async claim(workerId: string, leaseSeconds: number) {
    const encoded = await this.redis.eval<[string, string, string, string, string, string], string | AnalysisJob | null>(
      "local ids=redis.call('ZRANGEBYSCORE',KEYS[1],'-inf',ARGV[1],'LIMIT',0,1); if #ids==0 then return nil end; local id=ids[1]; if redis.call('ZREM',KEYS[1],id)==0 then return nil end; local raw=redis.call('GET',ARGV[4]..id); if not raw then return nil end; redis.call('ZADD',KEYS[2],ARGV[2],id); redis.call('SET',ARGV[5]..id,ARGV[3],'EX',ARGV[6]); return raw",
      [this.readyKey, this.leasedKey],
      [String(Date.now()), String(Date.now() + leaseSeconds * 1000), workerId, `${this.namespace}:job:`, `${this.namespace}:job-lease:`, String(leaseSeconds)],
    );
    return encoded ? decodedJob(encoded) : null;
  }

  async ack(jobId: string, workerId: string) {
    await this.redis.eval<[string, string], number>(
      "local o=redis.call('GET',KEYS[2]); if o~=ARGV[1] then return 0 end; redis.call('DEL',KEYS[2]); return redis.call('ZREM',KEYS[1],ARGV[2])",
      [this.leasedKey, this.leaseOwnerKey(jobId)], [workerId, jobId],
    );
  }

  async extendLease(jobId: string, workerId: string, leaseSeconds: number) {
    const result = await this.redis.eval<[string, string, string, string], number>(
      "local o=redis.call('GET',KEYS[2]); if o~=ARGV[1] then return 0 end; redis.call('EXPIRE',KEYS[2],ARGV[2]); redis.call('ZADD',KEYS[1],ARGV[3],ARGV[4]); return 1",
      [this.leasedKey, this.leaseOwnerKey(jobId)],
      [workerId, String(leaseSeconds), String(Date.now() + leaseSeconds * 1000), jobId],
    );
    return Number(result) === 1;
  }

  async requeue(jobId: string, workerId: string, delaySeconds = 0) {
    await this.redis.eval<[string, string, string], number>(
      "local o=redis.call('GET',KEYS[3]); if o~=ARGV[1] then return 0 end; redis.call('DEL',KEYS[3]); redis.call('ZREM',KEYS[2],ARGV[2]); redis.call('ZADD',KEYS[1],ARGV[3],ARGV[2]); return 1",
      [this.readyKey, this.leasedKey, this.leaseOwnerKey(jobId)],
      [workerId, jobId, String(Date.now() + delaySeconds * 1000)],
    );
  }

  async recoverExpired() {
    const result = await this.redis.eval<[string, string], number>(
      "local ids=redis.call('ZRANGEBYSCORE',KEYS[2],'-inf',ARGV[1]); local n=0; for _,id in ipairs(ids) do if redis.call('ZREM',KEYS[2],id)==1 then redis.call('DEL',ARGV[2]..id); redis.call('ZADD',KEYS[1],ARGV[1],id); n=n+1 end end; return n",
      [this.readyKey, this.leasedKey], [String(Date.now()), `${this.namespace}:job-lease:`],
    );
    return Number(result);
  }

  async queueStats() {
    const [ready, leased] = await Promise.all([this.redis.zcard(this.readyKey), this.redis.zcard(this.leasedKey)]);
    return { ready: Number(ready), leased: Number(leased) };
  }
}

export interface ReportStore {
  save(ownerWallet: string, report: unknown): Promise<StoredReport>;
  get(reportId: string): Promise<StoredReport | null>;
  read(record: StoredReport): Promise<unknown>;
  createShare(reportId: string): Promise<{ token: string; reportId: string }>;
  resolveShare(token: string): Promise<StoredReport | null>;
  revokeShare(token: string): Promise<boolean>;
}

function shareKey(token: string): string {
  return createHash("sha256").update(`pulse-share-v1\0${token}`).digest("hex");
}

export class MemoryReportStore implements ReportStore {
  private payloads = new Map<string, unknown>();
  private records = new Map<string, StoredReport>();
  private shares = new Map<string, string>();
  async save(ownerWallet: string, report: unknown) {
    const body = canonicalJson(report);
    const id = randomUUID();
    this.payloads.set(id, report);
    const record = Object.freeze({
      id, ownerWallet: ownerWallet.toLowerCase(), visibility: "private" as const,
      blobPath: `memory:${id}`, checksum: createHash("sha256").update(body).digest("hex"), createdAt: nowIso(),
    });
    this.records.set(id, record);
    return record;
  }
  async get(reportId: string) { return this.records.get(reportId) || null; }
  async read(record: StoredReport) { return this.payloads.get(record.id) ?? null; }
  async createShare(reportId: string) {
    if (!this.records.has(reportId)) throw new Error("Report not found");
    const token = `${randomUUID()}${randomUUID().replaceAll("-", "")}`;
    this.shares.set(shareKey(token), reportId);
    return Object.freeze({ token, reportId });
  }
  async resolveShare(token: string) {
    const reportId = this.shares.get(shareKey(token));
    return reportId ? this.get(reportId) : null;
  }
  async revokeShare(token: string) { return this.shares.delete(shareKey(token)); }
}

const KV_REPORT_FALLBACK_PREFIX = "kv-report:";
const MAX_KV_REPORT_FALLBACK_BYTES = 512 * 1024;

export type ReportStoreDependencies = Readonly<{
  redis?: Pick<Redis, "get" | "set" | "del">;
  putBlob?: typeof putBlob;
  fetchImpl?: typeof fetch;
}>;

export class VercelBlobReportStore implements ReportStore {
  private redis: Pick<Redis, "get" | "set" | "del">;
  private putBlob: typeof putBlob;
  private fetchImpl: typeof fetch;
  constructor(
    private token: string,
    redisUrl: string,
    redisToken: string,
    private retentionSeconds = 7_776_000,
    private namespace = "pulse",
    private access: "public" = "public",
    private encryptionKey = "",
    dependencies: ReportStoreDependencies = {},
  ) {
    this.redis = dependencies.redis || new Redis(redisUrl, redisToken);
    this.putBlob = dependencies.putBlob || putBlob;
    this.fetchImpl = dependencies.fetchImpl || fetch;
  }
  private recordKey(id: string) { return `${this.namespace}:report:${id}`; }
  private fallbackBodyKey(id: string) { return `${this.namespace}:report-body-fallback:${id}`; }
  private shareRecordKey(token: string) { return `${this.namespace}:report-share:${shareKey(token)}`; }
  async save(ownerWallet: string, report: unknown) {
    const body = canonicalJson(report);
    const checksum = createHash("sha256").update(body).digest("hex");
    const id = randomUUID();
    const blobPath = `reports/${this.namespace.replace(/[^a-zA-Z0-9_-]/g, "-")}/${id}.json`;
    const storedBody = encryptReport(body, this.encryptionKey);
    let persistedPath: string;
    try {
      const created = await this.putBlob(blobPath, storedBody, {
        access: this.access, token: this.token, addRandomSuffix: false, allowOverwrite: false,
        contentType: "application/json",
      });
      persistedPath = created.url;
    } catch (error) {
      const bodyBytes = Buffer.byteLength(body, "utf8");
      if (bodyBytes > MAX_KV_REPORT_FALLBACK_BYTES) throw error;
      // Paid delivery must not be lost because a Blob store is temporarily
      // unavailable or its public/private mode was configured incorrectly.
      // Redis remains server-authenticated, private, checksum-verified and
      // uses the same retention bound as the primary report record.
      await this.redis.set(this.fallbackBodyKey(id), body, { ex: this.retentionSeconds });
      persistedPath = `${KV_REPORT_FALLBACK_PREFIX}${id}`;
      console.warn(`[report-store] Blob write failed; report ${id} was retained privately in KV fallback: ${error instanceof Error ? error.message : String(error)}`);
    }
    const record = Object.freeze({
      id, ownerWallet: ownerWallet.toLowerCase(), visibility: "private" as const,
      blobPath: persistedPath, checksum, createdAt: nowIso(),
    });
    await this.redis.set(this.recordKey(id), record, { ex: this.retentionSeconds });
    return record;
  }
  async get(reportId: string) { return this.redis.get<StoredReport>(this.recordKey(reportId)); }
  async read(record: StoredReport) {
    const storedPayload = record.blobPath.startsWith(KV_REPORT_FALLBACK_PREFIX)
      ? await this.redis.get<string>(this.fallbackBodyKey(record.id))
      : decryptReport(await this.readPublicBlob(record.blobPath), this.encryptionKey);
    const payload = typeof storedPayload === "string" ? storedPayload : storedPayload ? canonicalJson(storedPayload) : null;
    if (!payload) return null;
    const checksum = createHash("sha256").update(payload).digest("hex");
    if (checksum !== record.checksum) throw new Error("Stored report checksum mismatch");
    return parseStoredReport(payload);
  }
  private async readPublicBlob(url: string) {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) throw new Error(`Blob HTTP ${response.status}`);
        return await response.text();
      } catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
    throw new Error(`Report storage temporarily unavailable: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }
  async createShare(reportId: string) {
    if (!await this.get(reportId)) throw new Error("Report not found");
    const token = `${randomUUID()}${randomUUID().replaceAll("-", "")}`;
    await this.redis.set(this.shareRecordKey(token), reportId, { ex: this.retentionSeconds });
    return Object.freeze({ token, reportId });
  }
  async resolveShare(token: string) {
    const reportId = await this.redis.get<string>(this.shareRecordKey(token));
    return reportId ? this.get(reportId) : null;
  }
  async revokeShare(token: string) { return (await this.redis.del(this.shareRecordKey(token))) > 0; }
}

export type PersistenceConfig = Readonly<{
  QUEUE_PROVIDER: "memory" | "upstash_kv" | "redis";
  REDIS_URL?: string;
  STORAGE_PROVIDER: "memory" | "vercel_blob";
  KV_REST_API_URL: string;
  KV_REST_API_TOKEN: string;
  BLOB_READ_WRITE_TOKEN: string;
  JOB_STAGE_RETENTION_DAYS: number;
  REPORT_RETENTION_DAYS: number;
  PERSISTENCE_NAMESPACE?: string;
  BLOB_ACCESS?: "public";
  REPORT_ENCRYPTION_KEY?: string;
}>;

export function createPersistence(config: PersistenceConfig): {
  jobs: JobStore;
  reports: ReportStore;
} {
  const redisUrl = config.QUEUE_PROVIDER === "redis" ? config.REDIS_URL || "" : config.KV_REST_API_URL;
  if (config.QUEUE_PROVIDER === "redis" && !/^rediss?:\/\//.test(redisUrl)) throw new Error("QUEUE_PROVIDER=redis requires REDIS_URL");
  const jobs = config.QUEUE_PROVIDER !== "memory"
    ? new RedisJobStore(
        redisUrl,
        config.KV_REST_API_TOKEN,
        config.JOB_STAGE_RETENTION_DAYS * 86_400,
        config.PERSISTENCE_NAMESPACE || "pulse",
      )
    : new MemoryJobStore();
  const reports = config.STORAGE_PROVIDER === "vercel_blob"
    ? new VercelBlobReportStore(
        config.BLOB_READ_WRITE_TOKEN, redisUrl, config.KV_REST_API_TOKEN,
        config.REPORT_RETENTION_DAYS * 86_400,
        config.PERSISTENCE_NAMESPACE || "pulse",
        config.BLOB_ACCESS || "public",
        config.REPORT_ENCRYPTION_KEY || "",
      )
    : new MemoryReportStore();
  return Object.freeze({ jobs, reports });
}

// Compatibility for operational scripts; accepts REST or native Redis URLs.
export { RedisJobStore as UpstashJobStore };
