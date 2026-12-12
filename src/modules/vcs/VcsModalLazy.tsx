import { lazy } from "react";

export const VcsModal = lazy(() =>
  import("./VcsModal").then((m) => ({ default: m.VcsModal })),
);
