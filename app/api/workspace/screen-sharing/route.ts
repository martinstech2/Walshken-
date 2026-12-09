import {database,fail,handleError,json,checkOrigin,payload} from "@/lib/walshken/server";
import {screenContext,screenSharingAction} from "@/lib/walshken/screen-sharing";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:Request){try{const db=database(),ctx=await screenContext(db,request);return json(await screenSharingAction(db,ctx,new URL(request.url).searchParams.get("team")==="1"?"dashboard":"status",{}));}catch(e){return handleError(e);}}
export async function POST(request:Request){try{checkOrigin(request);const db=database(),ctx=await screenContext(db,request),d=await payload(request);if(typeof d.action!=="string")return fail(400,"Choose a sharing action.");return json(await screenSharingAction(db,ctx,d.action,d));}catch(e){return handleError(e);}}
