import { lazy } from "react";

export const AgentPane = lazy(() =>
  import("./AgentPane").then((m) => ({ default: m.AgentPane })),
);
