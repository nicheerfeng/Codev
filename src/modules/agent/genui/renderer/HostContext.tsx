import { createContext, useContext, type ReactNode } from "react";

export interface GenUiHostHandlers {
  sessionId?: string;
  onOpenFile?: (path: string) => void;
  onToAssistant?: (message: string, context?: unknown) => void;
}

const GenUiHostContext = createContext<GenUiHostHandlers | undefined>(undefined);

export function GenUiHostProvider({
  value,
  children,
}: {
  value?: GenUiHostHandlers;
  children: ReactNode;
}) {
  return <GenUiHostContext.Provider value={value}>{children}</GenUiHostContext.Provider>;
}

export function useGenUiHost(): GenUiHostHandlers | undefined {
  return useContext(GenUiHostContext);
}
