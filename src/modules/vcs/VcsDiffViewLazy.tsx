import { lazy } from "react";

export const VcsDiffView = lazy(() =>
  import("./VcsDiffView").then((m) => ({ default: m.VcsDiffView })),
);
