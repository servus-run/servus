import type { ActionType } from "../shared/types.js";

export type ActivityStatusFilter = "all" | "active" | "failed" | "succeeded" | "cancelled";

export const ACTIVITY_STATUS_FILTERS: readonly ActivityStatusFilter[] = [
  "all",
  "active",
  "failed",
  "succeeded",
  "cancelled",
];

export const ACTIVITY_TYPE_FILTERS: readonly ActionType[] = [
  "deploy",
  "restart",
  "start",
  "stop",
  "destroy",
];
