import { saveResendEvent, verifyResendEvent } from "@/lib/walshken/resend-events";
import { database, fail, handleError, json } from "@/lib/walshken/server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    if (process.env.VERCEL_ENV !== "production") return fail(404, "Employee email delivery events are unavailable.");
    const event = await verifyResendEvent(request, process.env.WALSHKEN_ONBOARDING_RESEND_WEBHOOK_SECRET ?? "");
    if (event) await saveResendEvent(database(), event);
    return json({ ok: true });
  } catch (error) { return handleError(error); }
}
