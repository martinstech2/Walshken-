import {headers} from "next/headers";
import {redirect} from "next/navigation";
import {workspaceDatabase} from "@/lib/walshken/database";
import {actorFor,cookieValue} from "@/lib/walshken/server";
import {itAccess} from "@/lib/walshken/it-super-admin";
import {ItSupportConsole} from "@/components/walshken/it-support-console";
export const dynamic="force-dynamic";
export const metadata={title:"IT Super Admin",robots:{index:false,follow:false}};
export default async function ItSupport(){
 const db=workspaceDatabase();if(!db)return redirect("/staff");
 const actor=await actorFor(db,cookieValue((await headers()).get("cookie")));
 if(!actor||!await itAccess(db,actor))return redirect("/staff");
 return <ItSupportConsole operator={actor.name}/>;
}
