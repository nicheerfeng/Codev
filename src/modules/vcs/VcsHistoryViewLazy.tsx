import { lazy } from "react";

export const VcsHistoryView = lazy(() =>
  import("./VcsHistoryView").then((m) => ({ default: m.VcsHistoryView })),
);
