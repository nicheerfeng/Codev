import { lazy } from "react";

export const NewEditorDialog = lazy(() =>
  import("./NewEditorDialog").then((m) => ({ default: m.NewEditorDialog })),
);
