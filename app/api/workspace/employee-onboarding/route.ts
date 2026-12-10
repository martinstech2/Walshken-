import { approveEmployeeOnboardingAddress, employeeOnboardingStatus, sendEmployeeOnboarding } from "@/lib/walshken/employee-onboarding";
import { appointDedicatedSuperAdmin, ownerProvisioningStatus, provisionReviewedRoster, rotateReviewedRosterCredentials } from "@/lib/walshken/owner-roster-provisioning";
import { checkOrigin, currentActor, database, email, fail, handleError, json, payload, str } from "@/lib/walshken/server";

export const runtime = "nodejs";
export const maxDuration = 300;

async function workspaceActor(request: Request) {
  const db = database();
  const actor = await currentActor(db, request);
  if (!actor) return fail(401, "Sign in to your staff workspace.");
  return { actor, db };
}

export async function GET(request: Request) {
  try {
    const { actor, db } = await workspaceActor(request);
    const status=await employeeOnboardingStatus(db,actor);
    return json({...status,ownerProvisioning:await ownerProvisioningStatus(db,actor)});
  } catch (error) { return handleError(error); }
}

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const { actor, db } = await workspaceActor(request);
    const data = await payload(request);
    if (data.action === "provision-reviewed-passwords") {
      const csv=await provisionReviewedRoster(request,db,actor,data);
      return new Response(csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="Walshken-43-initial-credentials.csv"',"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","X-Content-Type-Options":"nosniff"}});
    }
    if(data.action==="rotate-roster-credentials"){const csv=await rotateReviewedRosterCredentials(request,db,actor,data);return new Response(csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="Walshken-42-new-credentials.csv"',"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","X-Content-Type-Options":"nosniff"}});}
    if (data.action === "appoint-dedicated-admin") return await appointDedicatedSuperAdmin(db,actor,data);
    if (data.action === "approve-recipient") {
      if (data.confirmed !== true) return fail(400, "Confirm the official address before approving the recipient.");
      return json(await approveEmployeeOnboardingAddress(db, actor, str(data.employeeId, "employee", 80), email(data.recipientEmail)));
    }
    return json(await sendEmployeeOnboarding(db, actor, data));
  } catch (error) { return handleError(error); }
}
