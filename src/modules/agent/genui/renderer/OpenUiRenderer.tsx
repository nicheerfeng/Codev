import React, {
  Component,
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;
import {
  createRendererRuntime,
  parseStructuredRules,
  rendersSame,
  validate,
  type ActionEvent,
  type ActionPlan,
  type ElementNode,
  type Library,
  type OpenUIError,
  type ParseResult,
  type RendererRuntime,
  type RendererTree,
  type RendererView,
} from "../core";
import {
  OpenUiContext,
  useOpenUi,
  type OpenUiContextValue,
  type OpenUiFormValidation,
} from "./OpenUiContext";

export type OpenUiComponentRenderer<P = Record<string, unknown>> = ComponentType<{
  props: P;
  renderNode: (value: unknown) => ReactNode;
  statementId?: string;
}>;

export interface OpenUiRendererProps {
  response: string;
  library: Library<OpenUiComponentRenderer<any>, string>;
  isStreaming?: boolean;
  onAction?: (event: ActionEvent) => void;
  onError?: (errors: OpenUIError[]) => void;
  onParseResult?: (result: ParseResult | null) => void;
  onTreeChange?: (tree: RendererTree) => void;
}

interface ErrorBoundaryProps {
  children: ReactNode;
  componentName: string;
  onFailure: (owner: object, error: Error | null) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class ElementErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  private lastValidChildren: ReactNode = null;
  private readonly owner = {};

  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidMount(): void {
    if (!this.state.hasError) {
      this.lastValidChildren = this.props.children;
      this.props.onFailure(this.owner, null);
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (!this.state.hasError) {
      this.lastValidChildren = this.props.children;
    }
    if (this.state.hasError && prevProps.children !== this.props.children) {
      this.setState({ hasError: false });
      this.props.onFailure(this.owner, null);
    }
  }

  componentDidCatch(error: Error): void {
    this.props.onFailure(this.owner, error);
  }

  render() {
    return this.state.hasError ? this.lastValidChildren : this.props.children;
  }
}

function renderDeep(value: unknown): ReactNode {
  if (value == null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) => <Fragment key={idx}>{renderDeep(item)}</Fragment>);
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (obj.type === "element") {
      return <RenderNode node={obj as unknown as ElementNode} />;
    }
  }
  return null;
}

const RenderNode = React.memo(
  function RenderNode({ node }: { node: ElementNode }) {
    const { library, setRenderError } = useOpenUi();
    const Comp = library.components[node.typeName]?.component as
      | OpenUiComponentRenderer<any>
      | undefined;
    const onFailure = useCallback(
      (owner: object, error: Error | null) => {
        setRenderError(owner, error ? { component: node.typeName, error } : null);
      },
      [node.typeName, setRenderError],
    );
    if (!Comp) return null;
    return (
      <ElementErrorBoundary componentName={node.typeName} onFailure={onFailure}>
        <RenderNodeInner el={node} Comp={Comp} />
      </ElementErrorBoundary>
    );
  },
  (prev, next) => rendersSame(prev.node, next.node),
);

function RenderNodeInner({
  el,
  Comp,
}: {
  el: ElementNode;
  Comp: OpenUiComponentRenderer<any>;
}) {
  const { renderNode } = useOpenUi();
  return <Comp props={el.props} renderNode={renderNode} statementId={el.statementId} />;
}

interface FieldRegistration {
  getValue: () => unknown;
  rules: unknown;
}

function useFormValidation(): OpenUiFormValidation {
  const fieldsRef = useRef<Map<string, Map<string, FieldRegistration>>>(new Map());
  const [errors, setErrors] = useState<Map<string, string>>(() => new Map());

  const register = useCallback(
    (formName: string, fieldName: string, getValue: () => unknown, rules: unknown) => {
      if (!fieldsRef.current.has(formName)) fieldsRef.current.set(formName, new Map());
      fieldsRef.current.get(formName)!.set(fieldName, { getValue, rules });
      return () => {
        fieldsRef.current.get(formName)?.delete(fieldName);
      };
    },
    [],
  );

  const validateForm = useCallback((formName: string) => {
    const map = fieldsRef.current.get(formName);
    if (!map) return true;
    const next = new Map<string, string>();
    let valid = true;
    for (const [fieldName, reg] of map) {
      const parsedRules = parseStructuredRules(reg.rules);
      if (parsedRules.length === 0) continue;
      const err = validate(reg.getValue(), parsedRules);
      if (err) {
        valid = false;
        next.set(`${formName}:${fieldName}`, err);
      }
    }
    setErrors((prev) => {
      const merged = new Map(prev);
      for (const k of [...merged.keys()]) {
        if (k.startsWith(`${formName}:`)) merged.delete(k);
      }
      for (const [k, v] of next) merged.set(k, v);
      return merged;
    });
    return valid;
  }, []);

  const getFieldError = useCallback(
    (formName: string | undefined, fieldName: string) =>
      formName ? errors.get(`${formName}:${fieldName}`) : undefined,
    [errors],
  );

  const clearFieldError = useCallback((formName: string | undefined, fieldName: string) => {
    if (!formName) return;
    const key = `${formName}:${fieldName}`;
    setErrors((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);

  return useMemo(
    () => ({ register, validateForm, getFieldError, clearFieldError }),
    [register, validateForm, getFieldError, clearFieldError],
  );
}

function RuntimeView({
  runtime,
  library,
  response,
  isStreaming,
  onTreeChange,
}: {
  runtime: RendererRuntime;
  library: Library<OpenUiComponentRenderer<any>, string>;
  response: string;
  isStreaming: boolean;
  onTreeChange?: (tree: RendererTree) => void;
}) {
  const versionRef = useRef(0);
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      runtime.subscribe(() => {
        versionRef.current += 1;
        onStoreChange();
      }),
    [runtime],
  );
  const getSnapshot = useCallback(() => versionRef.current, []);
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useIsomorphicLayoutEffect(() => {
    runtime.mount();
    return () => {
      runtime.unmount();
    };
  }, [runtime]);

  const { view, tree } = runtime.render(response, isStreaming);
  const initialDeclarations = runtime.getParseResult()?.stateDeclarations;

  useIsomorphicLayoutEffect(() => {
    runtime.commit();
    onTreeChange?.(tree);
  }, [runtime, response, isStreaming, tree, onTreeChange]);

  const formValidation = useFormValidation();
  const renderNode = useCallback(renderDeep, []);
  const setRenderError = useCallback(
    (owner: object, failure: { component: string; error: unknown } | null) => {
      runtime.setRenderError(owner, failure);
    },
    [runtime],
  );
  const reportError = useCallback((_error: OpenUIError) => {
    // Errors are consolidated and delivered by runtime.commit() -> callbacks.onError.
  }, []);
  const triggerAction = useCallback(
    (label: string, formName: string | undefined, action?: ActionPlan) => {
      if (formName && !formValidation.validateForm(formName)) return;
      void view.triggerAction(label, formName, action);
    },
    [formValidation, view],
  );

  const contextValue = useMemo<OpenUiContextValue>(
    () => ({
      view,
      library,
      initialDeclarations,
      renderNode,
      setRenderError,
      reportError,
      formValidation,
      triggerAction,
    }),
    [
      view,
      library,
      initialDeclarations,
      renderNode,
      setRenderError,
      reportError,
      formValidation,
      triggerAction,
    ],
  );

  if (!tree.root) return null;
  return (
    <OpenUiContext.Provider value={contextValue}>
      <RenderNode node={tree.root} />
    </OpenUiContext.Provider>
  );
}

export function OpenUiRenderer({
  response,
  library,
  isStreaming = false,
  onAction,
  onError,
  onParseResult,
  onTreeChange,
}: OpenUiRendererProps) {
  const callbacksRef = useRef({ onAction, onError, onParseResult });
  useEffect(() => {
    callbacksRef.current = { onAction, onError, onParseResult };
  }, [onAction, onError, onParseResult]);

  const runtime = useMemo(
    () =>
      createRendererRuntime({
        library,
        callbacks: () => callbacksRef.current,
      }),
    [library],
  );

  return (
    <RuntimeView
      runtime={runtime}
      library={library}
      response={response}
      isStreaming={isStreaming}
      onTreeChange={onTreeChange}
    />
  );
}

export type { RendererView };
