import {createHmac,timingSafeEqual} from "node:crypto";
import {fail,json,now,run,type Db} from "./server";

const states={
  "email.delivered":"Delivered","email.delivery_delayed":"Delayed","email.bounced":"Bounced",
  "email.complained":"Complained","email.failed":"Failed",
} as const;

async function webhookBytes(request:Request) {
  if (Number(request.headers.get("content-length"))>65536) return fail(413,"Email event exceeds its size limit.");
  const reader=request.body?.getReader();
  if(!reader)return fail(400,"Email event body is required.");
  const chunks:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>65536){await reader.cancel().catch(()=>{});return fail(413,"Email event exceeds its size limit.");}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  return Buffer.concat(chunks);
}

export async function verifyResendEvent(request:Request,secret:string) {
  const key=/^whsec_[A-Za-z0-9+/=]+$/.test(secret)?Buffer.from(secret.slice(6),"base64"):null;
  if(!key||key.length<16)return fail(503,"The email events webhook is unconfigured.");
  const id=request.headers.get("svix-id")??"", signatures=request.headers.get("svix-signature")??"", stamp=request.headers.get("svix-timestamp")??"";
  if(!/^[A-Za-z0-9_-]{1,200}$/.test(id)||!/^[0-9]{10}$/.test(stamp)||Math.abs(Date.now()/1000-Number(stamp))>300||signatures.length>1300)return fail(401,"Email event signature is invalid.");
  const body=await webhookBytes(request);
  const expected=createHmac("sha256",key).update(id+"."+stamp+".").update(body).digest();
  const accepted=signatures.split(" ").some(value=>{
    if(!value.startsWith("v1,"))return false;
    const got=Buffer.from(value.slice(3),"base64");
    return got.length===expected.length&&timingSafeEqual(got,expected);
  });
  if(!accepted)return fail(401,"Email event signature is invalid.");
  let payload;
  try{payload=JSON.parse(body.toString("utf8"));}catch{return fail(400,"Email event data is invalid.");}
  const state=Object.hasOwn(states,payload?.type) ? states[payload.type as keyof typeof states] : null;
  if(!state)return null;
  const receipt=payload?.data?.email_id,created=new Date(payload?.created_at??"");
  if(typeof receipt!=="string"||!/^[A-Za-z0-9_-]{1,200}$/.test(receipt)||!Number.isFinite(created.getTime()))return fail(400,"Email event record is invalid.");
  return {state,receipt,time:created.toISOString()};
}

export async function saveResendEvent(db:Db,event:NonNullable<Awaited<ReturnType<typeof verifyResendEvent>>>) {
  await run(db,`INSERT INTO walshken_email_receipts(receipt_id,state,event_at,recorded_at) VALUES(?,?,?,?)
    ON CONFLICT(receipt_id) DO UPDATE SET state=excluded.state,event_at=excluded.event_at,recorded_at=excluded.recorded_at
    WHERE excluded.event_at>walshken_email_receipts.event_at
      AND (walshken_email_receipts.state='Delayed' OR excluded.state<>'Delayed')
      AND (walshken_email_receipts.state<>'Complained' OR excluded.state='Complained')`,event.receipt,event.state,event.time,now());
}

export async function receiveResendEvent(db:Db,request:Request) {
  const event=await verifyResendEvent(request,process.env.WALSHKEN_RESEND_WEBHOOK_SECRET??"");
  if(event)await saveResendEvent(db,event);
  return json({ok:true});
}

export async function purgeOldResendEvents(db:Db) {
  const age=new Date(Date.now()-90*86_400_000).toISOString();
  const result=await run(db,`DELETE FROM walshken_email_receipts WHERE receipt_id IN (
    SELECT receipt_id FROM walshken_email_receipts WHERE recorded_at<? ORDER BY recorded_at,receipt_id LIMIT 200)`,age);
  return result.count;
}
