import { randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import {isComplimentaryTestWallet,type AppConfig} from "@pulse/config";
import { paymentPayer } from "./arcBudget.js";
import { asyncRoute } from "./httpResilience.js";
import { TerminalAuth } from "./terminalAuth.js";
import { createTerminalStore, MemoryTerminalStorage,TerminalStore } from "./terminalStore.js";

type Authorization = { owner:string; requestId:string };
const verified = new WeakMap<Request,Authorization>();
export const complimentaryAuthorization = (req: Request): Authorization|undefined => verified.get(req);
const walletSchema=z.string().regex(/^0x[\da-f]{40}$/i);

export function createTestWalletBilling(cfg: AppConfig, store?: TerminalStore) {
  const router=Router();
  const enabled=isComplimentaryTestWallet(cfg,cfg.TEST_WALLET_ADDRESS.trim());
  const namespace=`${cfg.PERSISTENCE_NAMESPACE}:test-wallet-billing`;
  const storage=store?.storage??(enabled&&cfg.QUEUE_PROVIDER==="memory"?new MemoryTerminalStorage():undefined);
  const auth=enabled?new TerminalAuth(storage?new TerminalStore(storage,namespace,1):createTerminalStore({...cfg,PERSISTENCE_NAMESPACE:namespace}),cfg.BASE_URL,true):null;
  router.post("/v1/test-wallet/eligibility",(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    return res.json({complimentary:isComplimentaryTestWallet(cfg,req.body?.wallet)});
  });
  router.post("/v1/test-wallet/challenge",asyncRoute(async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    const {wallet}=z.object({wallet:walletSchema}).strict().parse(req.body);
    if(!auth||!isComplimentaryTestWallet(cfg,wallet))return res.sendStatus(404);
    return res.json(await auth.challenge(wallet));
  }));
  router.post("/v1/test-wallet/verify",asyncRoute(async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    if(!auth)return res.sendStatus(404);
    const {challengeId,signature}=z.object({challengeId:z.string().regex(/^[A-Za-z\d_-]{32}$/),signature:z.string().regex(/^0x[\da-f]{130}$/i)}).strict().parse(req.body);
    try{return res.json(await auth.verify(challengeId,signature as `0x${string}`));}
    catch{return res.status(401).json({error:"Test-wallet ownership could not be verified"});}
  }));
  const identify=asyncRoute(async(req,res,next)=>{
    const route=cfg.routes[`${req.method.toUpperCase()} ${req.path}`];
    if(!auth||!route||route.free||route.priceUsd<=0)return next();
    const token=req.get("PULSE-TEST-SESSION");
    const walletHint=req.get("PULSE-TEST-WALLET")||paymentPayer(req.get("PAYMENT-SIGNATURE")||req.get("X-PAYMENT"));
    if(!token&&!isComplimentaryTestWallet(cfg,walletHint))return next();
    const session=token?await auth.authenticate(`Bearer ${token}`):null;
    if(!session||!isComplimentaryTestWallet(cfg,session.owner)||walletHint&&walletHint.toLowerCase()!==session.owner)return res.status(401).json({error:"Verify the complimentary test wallet",code:"test_wallet_sign_in_required"});
    const id=req.get("PULSE-TEST-REQUEST-ID");
    if(id&&!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))return res.status(400).json({error:"Invalid test request ID"});
    verified.set(req,{owner:session.owner,requestId:id??randomUUID()});
    res.setHeader("Cache-Control","no-store");
    return next();
  });
  return {router,identify};
}
