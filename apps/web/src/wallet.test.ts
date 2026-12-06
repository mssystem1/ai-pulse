import assert from "node:assert/strict";
import test from "node:test";
import { assertPaymentBalance, networkKeyForChainId, readPreferredNetwork, savePreferredNetwork, WEB_NETWORKS, switchWalletNetwork } from "./networks.js";
import { createWalletPaidFetch, findOkxProvider, validatePaymentChallenge, walletProviderName, type InjectedProvider } from "./wallet.js";
import { complimentaryWalletFetch } from "./complimentaryBilling.js";
import { API_BASE } from "./api.js";

test("persists the selected network across application starts", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  savePreferredNetwork(storage, "base");
  assert.equal(readPreferredNetwork(storage, ["xlayer", "base"]), "base");
});

test("validates the exact network, native-USDC asset, route, and approved price", () => {
  const network = WEB_NETWORKS.base;
  assert.doesNotThrow(() => validatePaymentChallenge({
    x402Version: 2,
    resource: { url: "http://localhost:4000/base/v1/analysis/fused/standard" },
    accepts: [{ scheme: "exact", network: network.caip2, asset: network.payment.address, amount: "250000", payTo: "0x0000000000000000000000000000000000000001" }],
  }, "http://localhost:4000/base/v1/analysis/fused/standard", "base", network));
});

test("requires the $0.20 Token Risk Guard price before wallet signing", () => {
  const network = WEB_NETWORKS.xlayer;
  const resource = "http://localhost:4000/xlayer/v1/preflight";
  const challenge = {
    x402Version: 2,
    resource: { url: resource },
    accepts: [{
      scheme: "exact",
      network: network.caip2,
      asset: network.payment.address,
      amount: "200000",
      payTo: "0x0000000000000000000000000000000000000001",
    }],
  };
  assert.doesNotThrow(() => validatePaymentChallenge(challenge, resource, "xlayer", network));
  assert.throws(() => validatePaymentChallenge({
    ...challenge,
    accepts: [{ ...challenge.accepts[0], amount: "150000" }],
  }, resource, "xlayer", network));
});

test("rejects a substituted chain, token, price, or resource before wallet signing", () => {
  const network = WEB_NETWORKS.arbitrum;
  const base = { x402Version: 2, resource: { url: "/arbitrum/v1/token/scan" }, accepts: [{ scheme: "exact", network: network.caip2, asset: network.payment.address, amount: "200000" }] };
  for (const challenge of [
    { ...base, accepts: [{ ...base.accepts[0], network: "eip155:8453" }] },
    { ...base, accepts: [{ ...base.accepts[0], asset: WEB_NETWORKS.base.payment.address }] },
    { ...base, accepts: [{ ...base.accepts[0], amount: "1000000" }] },
    { ...base, resource: { url: "/arbitrum/v1/preflight" } },
  ]) assert.throws(() => validatePaymentChallenge(challenge, "/arbitrum/v1/token/scan", "arbitrum", network));
});

test("switches an existing chain without attempting to add it", async () => {
  const calls: string[] = [];
  await switchWalletNetwork({ request: async ({ method }) => { calls.push(method); return method === "eth_chainId" ? WEB_NETWORKS.base.chainHex : null; } }, "base");
  assert.deepEqual(calls, ["wallet_switchEthereumChain", "eth_chainId"]);
});

test("adds a missing chain after EIP-4902", async () => {
  const calls: Array<{ method: string; params?: unknown[] }> = [];
  await switchWalletNetwork({ request: async (request) => {
    calls.push(request);
    if (calls.length === 1) throw Object.assign(new Error("missing"), { code: 4902 });
    return request.method === "eth_chainId" ? WEB_NETWORKS.arbitrum.chainHex : null;
  } }, "arbitrum");
  assert.equal(calls[1]?.method, "wallet_addEthereumChain");
  assert.deepEqual(calls.map(call => call.method), ["wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_switchEthereumChain", "eth_chainId"]);
  assert.deepEqual((calls[1]?.params?.[0] as { chainId: string }).chainId, WEB_NETWORKS.arbitrum.chainHex);
});

test("does not hide wallet rejection or provider-specific failures", async () => {
  const provider = { request: async () => { throw Object.assign(new Error("rejected"), { code: 4001 }); } };
  await assert.rejects(() => switchWalletNetwork(provider, "arc"), /rejected/);
  assert.equal(walletProviderName({ isOkxWallet: true } as InjectedProvider), "OKX Wallet");
  assert.equal(walletProviderName({ isMetaMask: true } as InjectedProvider), "MetaMask");
  assert.equal(walletProviderName({ isRabby: true } as InjectedProvider), "Rabby");
  assert.equal(walletProviderName({ isCoinbaseWallet: true } as InjectedProvider), "Base Account / Coinbase Wallet");
});

test("finds OKX Wallet before another extension in a multiplexed injected provider", () => {
  const metamask = { request: async () => null, isMetaMask: true } as InjectedProvider;
  const okx = { request: async () => null, isOkxWallet: true } as InjectedProvider;
  const ethereum = { request: async () => null, providers: [metamask, okx] } as InjectedProvider;
  assert.equal(findOkxProvider({ ethereum }), okx);
});

test("finds OKX Wallet through EIP-6963 without relying on window.ethereum ownership", () => {
  const metamask = { request: async () => null, isMetaMask: true } as InjectedProvider;
  const okx = { request: async () => null } as InjectedProvider;
  assert.equal(findOkxProvider({ ethereum: metamask }, [
    { info: { name: "MetaMask", rdns: "io.metamask" }, provider: metamask },
    { info: { name: "OKX Wallet", rdns: "com.okex.wallet" }, provider: okx },
  ]), okx);
});

test("reconciles wallet chain events with every supported PULSE network", () => {
  assert.equal(networkKeyForChainId("0xc4"), "xlayer");
  assert.equal(networkKeyForChainId("0x2105"), "base");
  assert.equal(networkKeyForChainId("0xa4b1"), "arbitrum");
  assert.equal(networkKeyForChainId("0x13b2"), "arc");
  assert.equal(networkKeyForChainId("0x4cef52"), null);
  assert.equal(networkKeyForChainId("0x1"), null);
});

test("fails closed on unavailable or insufficient fresh payment balance before signing", () => {
  assert.doesNotThrow(() => assertPaymentBalance(0.03, 0.03, "USDC", "Base"));
  assert.throws(() => assertPaymentBalance(undefined, 0.03, "USDC", "Base"), /Unable to verify/);
  assert.throws(() => assertPaymentBalance(0.029, 0.03, "USDC", "Base"), /Insufficient USDC/);
});

test("complimentary checkout signs ownership and aborts if standard billing resumes during the request", async () => {
  const originalFetch = globalThis.fetch;
  const owner = `0x${"b".repeat(40)}`;
  const challengeId = "n".repeat(32);
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const message = ["PULSE complimentary test access", "", `Origin: ${new URL(API_BASE).origin}`, `Wallet: ${owner}`, `Nonce: ${challengeId}`, `Expires: ${expiresAt}`, "", "Verify the test wallet for complimentary PULSE services. This signature does not authorize a payment, order or transfer."].join("\n");
  const token = "s".repeat(43);
  let signed = 0, requestId: string | null = null;
  globalThis.fetch = async (url, init) => {
    const request = new URL(String(url));
    const headers = new Headers(init?.headers);
    assert.equal(headers.has("PAYMENT-SIGNATURE"), false);
    assert.equal(init?.redirect, "error");
    if (request.pathname.endsWith("/challenge")) return Response.json({ challengeId, message, expiresAt });
    if (request.pathname.endsWith("/verify")) return Response.json({ owner, token, expiresAt });
    if (!headers.has("PULSE-TEST-SESSION")) {
      requestId = headers.get("PULSE-TEST-REQUEST-ID");
      return Response.json({code:"test_wallet_sign_in_required"}, {status:401});
    }
    assert.ok(requestId);
    assert.equal(headers.get("PULSE-TEST-REQUEST-ID"), requestId);
    assert.equal(headers.get("PULSE-TEST-SESSION"), token);
    return Response.json({}, {status:402});
  };
  try {
    const request = complimentaryWalletFetch(owner, async proof => { assert.equal(proof, message); signed++; return "proof"; });
    await assert.rejects(() => request(`${API_BASE}/base/v1/analysis/spot/standard`, {method:"POST"}), /Complimentary access changed/);
    assert.equal(signed, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("indicator payments pin the reviewed creator, six-decimal amount, route and native stablecoin on every supported checkout network", () => {
  const creator = "0x" + "4".repeat(40), id = "iqu_" + "5".repeat(32);
  for (const selected of ["xlayer", "base", "arbitrum"] as const) {
    const network = WEB_NETWORKS[selected], resource = `https://api.ai-pulse.tech/${selected}/v1/terminal/indicators/purchases/${id}`;
    const requirement = { scheme: "exact", network: network.caip2, asset: network.payment.address, amount: "1000", payTo: creator };
    const challenge = { x402Version: 2, resource: { url: resource }, accepts: [requirement] };
    assert.doesNotThrow(() => validatePaymentChallenge(challenge, resource, selected, network, "1000", creator));
    for (const changed of [
      { ...challenge, accepts: [{ ...requirement, network: "eip155:1" }] },
      { ...challenge, accepts: [{ ...requirement, asset: "0x" + "9".repeat(40) }] },
      { ...challenge, accepts: [{ ...requirement, amount: "1001" }] },
      { ...challenge, accepts: [{ ...requirement, payTo: "0x" + "8".repeat(40) }] },
      { ...challenge, accepts: [requirement, requirement] },
      { ...challenge, resource: { url: resource.replace(`/${selected}/`, selected === "base" ? "/xlayer/" : "/base/") } },
    ]) assert.throws(() => validatePaymentChallenge(changed, resource, selected, network, "1000", creator));
    assert.throws(() => validatePaymentChallenge(challenge, resource.replace(`/${selected}/`, selected === "base" ? "/xlayer/" : "/base/"), selected, network, "1000", creator), /route/);
  }
});

test("X Layer checkout signs the validated USDT0 challenge once and records recovery before submitting it", async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window"), originalFetch = globalThis.fetch;
  const calls: string[] = [], network = WEB_NETWORKS.xlayer, owner = "0x" + "6".repeat(40), creator = "0x" + "4".repeat(40);
  const path = "/v1/terminal/indicators/purchases/iqu_" + "5".repeat(32), resource = "https://api.ai-pulse.tech/xlayer" + path;
  let rejectSignature = false;
  const provider = { request: async ({ method }: { method: string }) => {
    if (method === "wallet_switchEthereumChain") return null;
    if (method === "eth_chainId") return network.chainHex;
    if (method === "eth_signTypedData_v4") { calls.push("signed"); if (rejectSignature) throw Object.assign(new Error("User rejected"), { code: 4001 }); return "0x" + "11".repeat(64) + "1b"; }
    throw new Error("Unexpected wallet request " + method);
  } };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __pulseDirectProvider: provider, location: { href: "https://app.ai-pulse.tech/trading-terminal" }, setTimeout, clearTimeout } });
  globalThis.fetch = async (_input, init) => {
    const signed = new Headers(init?.headers).has("PAYMENT-SIGNATURE"); calls.push(signed ? "submit-signed" : "request-quote");
    if (signed) return Response.json({ granted: true });
    const challenge = { x402Version: 2, resource: { url: resource }, accepts: [{ scheme: "exact", network: network.caip2, asset: network.payment.address, amount: "1000", payTo: creator, maxTimeoutSeconds: 300, extra: { name: "USDT0", version: "1" } }] };
    return Response.json(challenge, { status: 402, headers: { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(challenge)).toString("base64") } });
  };
  try {
    const paid = await createWalletPaidFetch(owner, "xlayer", { expectedPayTo: creator, approvedAmounts: { [path]: "1000" }, onPaymentAuthorization: () => calls.push("recovery-saved") });
    assert.equal((await paid(resource, { method: "POST" })).status, 200);
    assert.deepEqual(calls, ["request-quote", "signed", "recovery-saved", "submit-signed"]);
    calls.length = 0; rejectSignature = true;
    await assert.rejects(() => paid(resource, { method: "POST" }), /rejected/i);
    assert.deepEqual(calls, ["request-quote", "signed"]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window");
  }
});
