import {database,checkOrigin,handleError,json,payload,fail} from "@/lib/walshken/server";
import {requireItActor,itDirectory,changeItGrant,inspectStaffAccess} from "@/lib/walshken/it-super-admin";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:Request){
 try{const db=database(),{actor}=await requireItActor(db,request);return json(await itDirectory(db,actor));}catch(error){return handleError(error);}
}
export async function POST(request:Request){
 try{checkOrigin(request);const db=database(),{actor}=await requireItActor(db,request),data=await payload(request);
 if(data.action==="inspect")return json(await inspectStaffAccess(db,actor,data));
 if(data.action==="grant"||data.action==="revoke")return json(await changeItGrant(db,actor,data));
 return fail(400,"Unknown IT action.");}catch(error){return handleError(error);}
}
