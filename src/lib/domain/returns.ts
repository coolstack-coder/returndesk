// The ReturnDesk domain: vocabulary and lifecycle rules.
//
// This file is deliberately free of any server or browser imports so the
// exact same rules drive both the API (which enforces them) and the UI
// (which only offers what the API would accept).

export const STATUSES = ["open", "in_review", "approved", "rejected", "completed"] as const;
export type Status = (typeof STATUSES)[number];

export const REASONS = ["damaged", "wrong_item", "size_issue", "not_as_described", "changed_mind"] as const;
export type Reason = (typeof REASONS)[number];

export const RESOLUTIONS = ["refund", "replacement", "store_credit"] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

export const STATUS_LABELS: Record<Status, string> = {
  open: "Open",
  in_review: "In Review",
  approved: "Approved",
  rejected: "Rejected",
  completed: "Completed",
};

export const REASON_LABELS: Record<Reason, string> = {
  damaged: "Damaged",
  wrong_item: "Wrong Item",
  size_issue: "Size Issue",
  not_as_described: "Not As Described",
  changed_mind: "Changed Mind",
};

export const RESOLUTION_LABELS: Record<Resolution, string> = {
  refund: "Refund",
  replacement: "Replacement",
  store_credit: "Store Credit",
};

// Rule 1 — the only legal moves. Anything not listed here is refused.
//   open → in_review → approved → completed
//                    ↘ rejected
const TRANSITIONS: Record<Status, readonly Status[]> = {
  open: ["in_review"],
  in_review: ["approved", "rejected"],
  approved: ["completed"],
  rejected: [],
  completed: [],
};

export function allowedTransitions(from: Status): readonly Status[] {
  return TRANSITIONS[from];
}

export function canTransition(from: Status, to: Status): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isFinal(status: Status): boolean {
  return TRANSITIONS[status].length === 0;
}

// Rule 3 — a request stops being "live" once it is closed out.
export function isLive(status: Status): boolean {
  return !isFinal(status);
}

// Rule 4 — once a decision has been made the customer/item details freeze.
const DECIDED: readonly Status[] = ["approved", "rejected", "completed"];
export function isLocked(status: Status): boolean {
  return DECIDED.includes(status);
}

// Rule 5 — only requests nobody has committed to can be taken off the desk.
const REMOVABLE: readonly Status[] = ["open", "rejected"];
export function isRemovable(status: Status): boolean {
  return REMOVABLE.includes(status);
}

// Wording for the button that performs each transition.
export const TRANSITION_VERBS: Record<Status, string> = {
  open: "Reopen",
  in_review: "Start review",
  approved: "Approve",
  rejected: "Reject",
  completed: "Mark completed",
};
