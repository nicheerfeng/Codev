/**
 * Zero-Zod Library & JSON Schema builder for OpenUI 1.0 in Codev.
 * Both runtime parsing (`toJSONSchema`) and `SKILL.md` generation derive from this single model.
 */
import { ACTION_DEFS } from "./parser/builtins";
import type { FunctionSchema, JSONSchemaDef, LibraryJSONSchema } from "./parser/types";

export type { LibraryJSONSchema } from "./parser/types";

export interface PropDef {
  name: string;
  /** Human-readable signature type, e.g. `string`, `Component[]`, `"primary" | "outline"`. */
  type: string;
  /** Optional parameter — omitted from `schema.required`. */
  optional?: boolean;
  /** Enables two-way `$var` binding (`$binding<...>`). */
  bindable?: boolean;
  /** Default value when omitted/null. */
  default?: unknown;
  /** Optional raw JSON Schema fragment for stricter parser validation. */
  schema?: Record<string, unknown>;
  /** Short description for skill docs. */
  description?: string;
}

export interface ComponentRenderProps<P = Record<string, unknown>, RenderNode = unknown> {
  props: P;
  renderNode: (value: unknown) => RenderNode;
  statementId?: string;
}

export interface ComponentDef<C = unknown> {
  name: string;
  description: string;
  props: readonly PropDef[];
  /** Group label used when generating `SKILL.md`. */
  group?: string;
  component: C;
  bindableProps: ReadonlySet<string>;
}

export interface FunctionDef {
  name: string;
  description: string;
  params: readonly PropDef[];
  returns?: string;
  fn: (args: Record<string, unknown>) => unknown;
}

export interface ActionDef {
  name: string;
  description: string;
  params: readonly PropDef[];
}

export interface LibraryComponentEntry<C = unknown> {
  name: string;
  description: string;
  props: { shape: Record<string, { bindable: boolean }> };
  propDefs: readonly PropDef[];
  bindableProps: ReadonlySet<string>;
  group?: string;
  component: C;
}

export interface Library<C = unknown, A extends string = string> {
  id?: string;
  root?: string;
  components: Record<string, LibraryComponentEntry<C>>;
  functions?: Record<string, FunctionDef>;
  actions?: Record<A, ActionDef>;
  toJSONSchema(): LibraryJSONSchema;
  buildSignature(name: string): string;
}

export function defineComponent<C>(config: {
  name: string;
  description: string;
  props: readonly PropDef[];
  group?: string;
  component: C;
}): ComponentDef<C> {
  const bindableProps = new Set(config.props.filter((p) => p.bindable).map((p) => p.name));
  return {
    name: config.name,
    description: config.description,
    props: config.props,
    group: config.group,
    component: config.component,
    bindableProps,
  };
}

function propToJsonSchema(p: PropDef): Record<string, unknown> {
  if (p.schema) return p.default !== undefined ? { ...p.schema, default: p.default } : p.schema;
  const base: Record<string, unknown> = {};
  if (p.type === "string") base.type = "string";
  else if (p.type === "number") base.type = "number";
  else if (p.type === "boolean") base.type = "boolean";
  else if (p.type === "ActionExpression") base.$ref = "#/$defs/ActionExpression";
  else if (p.type.endsWith("[]")) base.type = "array";
  if (p.default !== undefined) base.default = p.default;
  if (p.description) base.description = p.description;
  return base;
}

function propsToObjectSchema(props: readonly PropDef[]): JSONSchemaDef {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const p of props) {
    properties[p.name] = propToJsonSchema(p);
    if (!p.optional && p.default === undefined) required.push(p.name);
  }
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

export function formatComponentSignature(name: string, props: readonly PropDef[]): string {
  const args = props.map((p) => {
    const opt = p.optional ? "?" : "";
    const ty = p.bindable ? `$binding<${p.type}>` : p.type;
    return `${p.name}${opt}: ${ty}`;
  });
  return `${name}(${args.join(", ")})`;
}

export function createGenUiLibrary<C = unknown, A extends string = string>(config: {
  id?: string;
  root: string;
  components: readonly ComponentDef<C>[];
  functions?: readonly FunctionDef[];
  actions?: readonly ActionDef[];
}): Library<C, A> {
  const components: Record<string, LibraryComponentEntry<C>> = {};
  for (const def of config.components) {
    const shape: Record<string, { bindable: boolean }> = {};
    for (const p of def.props) {
      shape[p.name] = { bindable: Boolean(p.bindable) };
    }
    components[def.name] = {
      name: def.name,
      description: def.description,
      props: { shape },
      propDefs: def.props,
      bindableProps: def.bindableProps,
      group: def.group,
      component: def.component,
    };
  }

  const functions = config.functions?.length
    ? Object.fromEntries(config.functions.map((f) => [f.name, f]))
    : undefined;
  const actions = config.actions?.length
    ? (Object.fromEntries(config.actions.map((a) => [a.name, a])) as Record<A, ActionDef>)
    : undefined;

  let cachedSchema: LibraryJSONSchema | null = null;

  const toJSONSchema = (): LibraryJSONSchema => {
    if (cachedSchema) return cachedSchema;
    const defs: Record<string, JSONSchemaDef> = {};
    const properties: Record<string, unknown> = {};
    for (const def of config.components) {
      defs[def.name] = propsToObjectSchema(def.props);
      properties[def.name] = { $ref: `#/$defs/${def.name}` };
    }
    for (const [k, v] of Object.entries(ACTION_DEFS)) {
      defs[k] = v as JSONSchemaDef;
    }
    const fnSchemas: Record<string, FunctionSchema> | undefined = functions
      ? Object.fromEntries(
          Object.entries(functions).map(([name, f]) => [
            name,
            {
              description: f.description,
              params: propsToObjectSchema(f.params),
            },
          ]),
        )
      : undefined;
    const actionSchemas: Record<string, FunctionSchema> | undefined = actions
      ? Object.fromEntries(
          Object.entries(actions).map(([name, a]) => [
            name,
            {
              description: (a as ActionDef).description,
              params: propsToObjectSchema((a as ActionDef).params),
            },
          ]),
        )
      : undefined;

    cachedSchema = {
      $defs: defs,
      properties,
      ...(fnSchemas ? { functions: fnSchemas } : {}),
      ...(actionSchemas ? { actions: actionSchemas } : {}),
    };
    return cachedSchema;
  };

  return {
    id: config.id,
    root: config.root,
    components,
    functions,
    actions,
    toJSONSchema,
    buildSignature(name: string) {
      const def = components[name];
      return def ? formatComponentSignature(name, def.propDefs) : `${name}()`;
    },
  };
}
