import {headers} from "next/headers";
import {workspaceDatabase} from "@/lib/walshken/database";
import {actorFor,cookieValue,needsStaffMfa} from "@/lib/walshken/server";
import {screenSharingEnabled} from "@/lib/walshken/screen-sharing";
import {staffFeatureAllowed} from "@/lib/walshken/workspace-features";
import {ScreenShareConsentPrompt} from "@/components/walshken/screen-sharing";
import "@/components/walshken/screen-sharing.css";

export default async function StaffLayout({children}:{children:React.ReactNode}){
 // A persistent layout owns the live capture across normal Next.js staff
 // navigation. Sign-in/out uses a full document transition; the publisher
 // is never kept alive across account changes or departure from the portal.
 let employeeId:string|null=null;
 if(screenSharingEnabled()){
  try{
   const db=workspaceDatabase();
   if(db){
    const actor=await actorFor(db,cookieValue((await headers()).get("cookie")));
    if(actor?.role==="employee"&&actor.org_id==="walshken"&&!needsStaffMfa(actor)&&staffFeatureAllowed(actor,"attendance","view"))employeeId=actor.id;
   }
  }catch{console.error("Walshken screen-sharing layout authorization unavailable");}
 }
 return employeeId?<ScreenShareConsentPrompt key={employeeId}>{children}</ScreenShareConsentPrompt>:<>{children}</>;
}
