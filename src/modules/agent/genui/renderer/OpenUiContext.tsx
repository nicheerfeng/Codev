import { createContext, useContext, type ReactNode } from "react";
import {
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
  const { view, formName } = useOpenUi();
  return resolveStateField(
    name,
    propValue,
    view.store,
    view.evaluationContext,
    (fieldName) => view.getFieldValue(formName, fieldName),
    (fieldName, next) => view.setFieldValue(formName, undefined, fieldName, next),
  );
}
