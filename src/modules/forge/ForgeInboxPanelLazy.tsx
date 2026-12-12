import { lazy } from "react";

export const ForgeInboxPanel = lazy(() =>
  import("./ForgeInboxPanel").then((m) => ({ default: m.ForgeInboxPanel })),
);
