import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import {
  isReactiveAssign,
  resolveStateField,
  type ActionPlan,
  type Library,
  type OpenUIError,
  type RendererView,
} from "../core";
import type { RenderFailure } from "../core/runtime/renderer/errors";

export interface OpenUiFormValidation {
  register(
    formName: string,
    fieldName: string,
    getValue: () => unknown,
    rules: unknown,
  ): () => void;
  validateForm(formName: string): boolean;
  getFieldError(formName: string | undefined, fieldName: string): string | undefined;
  clearFieldError(formName: string | undefined, fieldName: string): void;
}

export interface OpenUiContextValue {
  view: RendererView;
  library: Library<any, any>;
  formName?: string;
  initialDeclarations?: Record<string, unknown>;
  renderNode: (value: unknown) => ReactNode;
  setRenderError: (owner: object, failure: RenderFailure | null) => void;
  reportError: (error: OpenUIError) => void;
  formValidation: OpenUiFormValidation;
  triggerAction: (label: string, formName: string | undefined, action?: ActionPlan) => void;
}

export const OpenUiContext = createContext<OpenUiContextValue | null>(null);

export function useOpenUi(): OpenUiContextValue {
  const ctx = useContext(OpenUiContext);
  if (!ctx) {
    throw new Error("OpenUI component must be rendered inside <OpenUiRenderer>.");
  }
  return ctx;
}

export function useOpenUiFormScope(formName: string): OpenUiContextValue {
  const ctx = useOpenUi();
  return { ...ctx, formName };
}

export function useOpenUiField(name: string, propValue: unknown) {
  const { view, formName, initialDeclarations } = useOpenUi();
  // Subscribe directly to the store so bound controls always re-render when
  // defaults hydrate or state mutates, even when React.memo skips outer nodes.
  useSyncExternalStore(
    view.store.subscribe,
    view.store.getSnapshot,
    view.store.getSnapshot,
  );
  const field = resolveStateField(
    name,
    propValue,
    view.store,
    view.evaluationContext,
    (fieldName) => view.getFieldValue(formName, fieldName),
    (fieldName, next) => view.setFieldValue(formName, undefined, fieldName, next),
  );
  if (
    field.isReactive &&
    field.value === undefined &&
    isReactiveAssign(propValue) &&
    initialDeclarations &&
    Object.prototype.hasOwnProperty.call(initialDeclarations, propValue.target)
  ) {
    return { ...field, value: initialDeclarations[propValue.target] };
  }
  return field;
}
