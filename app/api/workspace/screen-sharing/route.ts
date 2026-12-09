import {currentActor,database,fail,handleError,json,checkOrigin,payload} from "@/lib/walshken/server";
import {screenSharingAction} from "@/lib/walshken/screen-sharing";
export const runtime="nodejs";
export async function GET(request:Request){try{const db=database(),actor=await currentActor(db,request);if(!actor)return fail(401,"Sign in required.");return json(await screenSharingAction(db,actor,"status",{}));}catch(e){return handleError(e);}}
export async function POST(request:Request){try{checkOrigin(request);const db=database(),actor=await currentActor(db,request);if(!actor)return fail(401,"Sign in required.");const d=await payload(request);return json(await screenSharingAction(db,actor,String(d.action??""),d));}catch(e){return handleError(e);}}
