import {API_BASE} from "./api";

type Session={token:string;owner:string;expiresAt:string};
type Challenge={challengeId:string;message:string;expiresAt:string};
const sessions=new Map<string,Session>();
const checks=new Map<string,Promise<Session>>();

export async function hasComplimentaryBilling(wallet:string):Promise<boolean> {
  try{
    const response=await fetch(`${API_BASE}/v1/test-wallet/eligibility`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({wallet}),cache:"no-store"});
    return response.ok&&(await response.json()).complimentary===true;
  }catch{return false;}
}

/** The server asks for ownership only when complimentary mode is active for
 * this exact address. An interrupted sign-in never falls through to payment. */
export function complimentaryWalletFetch(wallet:string,sign:(message:string)=>Promise<unknown>):typeof fetch {
  const owner=wallet.toLowerCase(),page=typeof window==="undefined"?"http://localhost":window.location.href;
  const api=new URL(`${API_BASE}/`,page);
  const key=`${api.origin}:${owner}`;
  const authorize=async()=>{
    const endpoint=(path:string)=>new URL(`${API_BASE}/v1/test-wallet/${path}`,page);
    const post=async <T>(path:string,body:unknown):Promise<T>=>{
      const response=await fetch(endpoint(path),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),redirect:"error"});
      if(!response.ok)throw new Error("Complimentary wallet sign-in failed");
      return response.json() as Promise<T>;
    };
    const challenge=await post<Challenge>("challenge",{wallet:owner});
    const lines=typeof challenge.message==="string"?challenge.message.split("\n"):[];
    if(!/^[A-Za-z\d_-]{32}$/.test(challenge.challengeId)||!(Date.parse(challenge.expiresAt)>Date.now())||lines.length!==8||
      lines[0]!=="PULSE complimentary test access"||!/^Origin: https?:\/\/[^\s]+$/.test(lines[2])||lines[3]!==`Wallet: ${owner}`||
      lines[4]!==`Nonce: ${challenge.challengeId}`||lines[5]!==`Expires: ${challenge.expiresAt}`||
      lines[7]!=="Verify the test wallet for complimentary PULSE services. This signature does not authorize a payment, order or transfer.")throw new Error("Unrecognized complimentary access challenge");
    const signature=await sign(challenge.message);
    const session=await post<Session>("verify",{challengeId:challenge.challengeId,signature});
    if(session.owner!==owner||!/^[A-Za-z\d_-]{43}$/.test(session.token)||!(Date.parse(session.expiresAt)>Date.now()))throw new Error("Complimentary sign-in did not match the connected wallet");
    sessions.set(key,session);
    return session;
  };
  return async(input,init)=>{
    const url=new URL(input instanceof Request?input.url:String(input),page);
    if(url.origin!==api.origin||!/^0x[\da-f]{40}$/.test(owner))return fetch(input,init);
    const headers=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));
    headers.set("PULSE-TEST-WALLET",owner);
    headers.set("PULSE-TEST-REQUEST-ID",crypto.randomUUID());
    const session=sessions.get(key);
    if(session&&Date.parse(session.expiresAt)>Date.now())headers.set("PULSE-TEST-SESSION",session.token);
    const retry=input instanceof Request?input.clone():input;
    const response=await fetch(input,{...init,headers,redirect:"error"});
    if(response.status!==401||(await response.clone().json().catch(()=>null))?.code!=="test_wallet_sign_in_required")return response;
    if(!checks.has(key))checks.set(key,authorize().finally(()=>checks.delete(key)));
    headers.set("PULSE-TEST-SESSION",(await checks.get(key)!).token);
    const result=await fetch(retry,{...init,headers,redirect:"error"});
    if(result.status===402)throw new Error("Complimentary access changed. Review the price before submitting again.");
    return result;
  };
}
