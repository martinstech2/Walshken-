import {headers} from "next/headers";
import {redirect} from "next/navigation";
import {database,actorFor,cookieValue,needsStaffMfa} from "@/lib/walshken/server";
import {ScreenSharingWorkspace} from "@/components/walshken/screen-sharing";
export const dynamic="force-dynamic";
export default async function ScreenSharingPage(){const db=database(),actor=await actorFor(db,cookieValue((await headers()).get("cookie")));if(!actor||needsStaffMfa(actor)||actor.role==="guest")return redirect("/staff");return <ScreenSharingWorkspace actor={{id:actor.id,name:actor.name,role:actor.role}}/>;}
