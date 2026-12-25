// ─────────────────────────────────────────────────────────────────────────────
// Reactive prop marker — zero-dependency replacement for Zod reactive wrapper.
// ─────────────────────────────────────────────────────────────────────────────

const reactiveSchemas = new WeakSet<object>();

/** Mark a prop descriptor object as reactive (`$binding` two-way binding). */
export function markReactive(schema: object): void {
  reactiveSchemas.add(schema);
}

/** Check if a prop descriptor was marked reactive. */
export function isReactiveSchema(schema: unknown): boolean {
  if (typeof schema !== "object" || schema === null) return false;
  if (reactiveSchemas.has(schema)) return true;
  return (schema as { bindable?: unknown }).bindable === true;
}

/** Helper to check whether a component's prop is bindable under a zero-zod Library. */
export function isBindableComponentProp(
  def:
    | {
        bindableProps?: ReadonlySet<string> | readonly string[];
        props?: { shape?: Record<string, unknown> };
      }
    | undefined,
  key: string,
): boolean {
  if (!def) return false;
  if (def.bindableProps) {
    return Array.isArray(def.bindableProps)
      ? def.bindableProps.includes(key)
      : (def.bindableProps as ReadonlySet<string>).has(key);
  }
  const propSchema = def.props?.shape?.[key];
  return isReactiveSchema(propSchema);
}
