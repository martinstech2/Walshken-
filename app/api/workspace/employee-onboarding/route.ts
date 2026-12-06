import { approveEmployeeOnboardingAddress, employeeOnboardingStatus, sendEmployeeOnboarding } from "@/lib/walshken/employee-onboarding";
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
    return json(await employeeOnboardingStatus(db, actor));
  } catch (error) { return handleError(error); }
}

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const { actor, db } = await workspaceActor(request);
    const data = await payload(request);
    if (data.action === "approve-recipient") {
      if (data.confirmed !== true) return fail(400, "Confirm the official address before approving the recipient.");
      return json(await approveEmployeeOnboardingAddress(db, actor, str(data.employeeId, "employee", 80), email(data.recipientEmail)));
    }
    return json(await sendEmployeeOnboarding(db, actor, data));
  } catch (error) { return handleError(error); }
}
