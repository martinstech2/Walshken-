import {clientPortalEnabled} from "./client-feature";
import {saveResendEvent,verifyResendEvent} from "./resend-events";
import {resendWebhookSecret} from "./resend-settings";
import {fail,json,run,type Db} from "./server";

export async function recordClientEmailEvent(db:Db,request:Request){
  if(!clientPortalEnabled())return fail(404,"Client Portal is unavailable.");
  const event=await verifyResendEvent(request,await resendWebhookSecret(db)??"");
  if(event)await db.transaction(async tx=>{
    // Staff onboarding uses the same signed delivery ledger as staff notifications.
    await saveResendEvent(tx,event);
    await run(tx,`UPDATE client_notifications SET provider_delivery=?,provider_delivered_at=?
      WHERE provider_receipt=? AND (provider_delivered_at IS NULL OR provider_delivered_at<?)`,
    event.state,event.time,event.receipt,event.time);
  });
  return json({ok:true});
}
