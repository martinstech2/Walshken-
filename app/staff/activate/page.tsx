import type { Metadata } from "next";
import { StaffInvitationActivation } from "@/components/walshken/staff-invitation-activation";
import { workspaceDatabase } from "@/lib/walshken/database";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Activate staff access",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ActivateStaffPage() {
  return <StaffInvitationActivation ready={Boolean(workspaceDatabase())}/>;
}
