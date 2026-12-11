export const workspaceFeatures = {
  direct: "Direct messages", group: "Group messages", teams: "Teams", channels: "Channels",
  announcements: "Announcements", files: "Shared files", audio: "Audio calls", video: "Video calls",
  meetings: "Meetings", recording: "Meeting recordings", projects: "Projects", tasks: "Tasks",
  calendar: "Calendar", directory: "Employee directory", hr: "HR and employee administration",
  attendance: "Attendance", shifts: "Shifts", leave: "Leave", payroll: "Payroll", reports: "Reports",
  documents: "Documents", notifications: "Notifications", settings: "Settings", audit: "Audit history",
} as const;

export const workspaceActions = ["view", "create", "edit", "delete", "approve", "reject", "upload", "download", "export", "assign", "manage", "configure"] as const;
export type WorkspaceFeature = keyof typeof workspaceFeatures;
export type WorkspaceAction = (typeof workspaceActions)[number];
export type FeatureRule = {feature: WorkspaceFeature; action: WorkspaceAction; effect: "allow" | "deny"};
export type WorkspaceAccess = {role:string; workspaceRules?:FeatureRule[]; customRoleInactive?:boolean; it_super_admin?:boolean};

export function staffFeatureAllowed(actor: WorkspaceAccess, feature: WorkspaceFeature, action: WorkspaceAction = "view") {
  if (actor.role === "super_admin") return true;
  if (actor.customRoleInactive) return false;
  return !actor.workspaceRules?.some(rule => rule.effect === "deny" && rule.feature === feature && (rule.action === "view" || rule.action === action));
}

const chat = ["direct", "group", "channels", "announcements"] as const;
const calls = ["audio", "video", "meetings"] as const;
const sections: Record<string, WorkspaceFeature> = {
  projects: "projects", tasks: "tasks", calendar: "calendar", employees: "hr", directory: "directory",
  attendance: "attendance", approvals: "attendance", timesheets: "attendance", corrections: "attendance",
  shifts: "shifts", leave: "leave", "holiday-calendar": "calendar", salary: "payroll", payroll: "payroll",
  reports: "reports", performance: "reports", documents: "documents", notifications: "notifications",
  organization: "teams", departments: "teams", teams: "teams", governance: "settings",
  integrations: "settings", settings: "settings", "communication-policy": "settings",
  audit: "audit", website: "settings", countries: "settings", roles: "settings",
  scheduling: "shifts", holidays: "calendar", privacy:"hr", "document-security":"documents",
};

export function staffSectionAllowed(actor: WorkspaceAccess, section: string) {
  // Administrative oversight remains available without granting private
  // message content or overriding individual chat feature permissions.
  if (section === "messages") return actor.role==="admin" || actor.role==="super_admin" || actor.it_super_admin===true || chat.some(feature => staffFeatureAllowed(actor, feature));
  if (section === "calls") return calls.some(feature => staffFeatureAllowed(actor, feature));
  const feature = sections[section];
  return !feature || staffFeatureAllowed(actor, feature);
}

export function staffChannelFeature(kind: string): WorkspaceFeature {
  if (kind === "Direct") return "direct";
  if (kind === "Group" || kind === "External") return "group";
  return "channels";
}

export function workspaceAction(action = ""): WorkspaceAction {
  if(action==="mark"||action==="mark-read"||action==="read-all"||action==="archive"||action==="restore")return "edit";
  if (/^(?:choose|list|history|review-list|choices|detail|preview|read|search|open|view)(?:-|$)/.test(action)) return "view";
  if (/^(?:approve|accept|publish|finalize)(?:-|$)|(?:^|-)approve$/.test(action)) return "approve";
  if (/^(?:deny|decline|reject)(?:-|$)/.test(action)) return "reject";
  if (/^(?:delete|remove|cancel|void|revoke)(?:-|$)/.test(action)) return "delete";
  if (/^(?:download|receipt)(?:-|$)/.test(action)) return "download";
  if (/^(?:export|csv|pdf|report)(?:-|$)/.test(action)) return "export";
  if (/^(?:assign|unassign|member|reassign)(?:-|$)/.test(action)) return "assign";
  if (/^(?:upload|attach|submit-file)(?:-|$)/.test(action)) return "upload";
  if (/^(?:settings|configure|policy|preferences)(?:-|$)/.test(action)) return "configure";
  if (/^(?:create|new|send|schedule|start|request|submit|add|invite)(?:-|$)/.test(action)) return "create";
  return "edit";
}
