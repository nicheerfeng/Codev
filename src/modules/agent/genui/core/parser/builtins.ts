/**
 * Built-in functions, action steps, and reserved calls for OpenUI 1.0 (zero-zod port).
 */
import type { ActionStep, CallDef, ParamMap } from "./types";

/** Resolve a field path on an object. Supports dot-paths: "state.name" → obj.state.name */
function resolveField(obj: unknown, path: string): unknown {
  if (!path || obj == null) return undefined;
  if (!path.includes(".")) return (obj as Record<string, unknown>)[path];
  let cur: unknown = obj;
  for (const p of path.split(".")) {
    if (cur == null) return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

export function toNumber(val: unknown): number {
  if (typeof val === "number") return val;
  if (typeof val === "string") {
    const n = Number(val);
    return Number.isNaN(n) ? 0 : n;
  }
  if (typeof val === "boolean") return val ? 1 : 0;
  return 0;
}

const sumOf = (arr: unknown[]) => arr.reduce<number>((a, b) => a + toNumber(b), 0);

/** Applies a numeric function to a number, or to each element of a list (nested lists too). */
const elementwise = (value: unknown, fn: (n: number) => number): number | number[] =>
  Array.isArray(value)
    ? (value.map((item) => elementwise(item, fn)) as number[])
    : fn(toNumber(value));

export interface BuiltinParamSpec {
  name: string;
  required?: boolean;
}

export interface BuiltinFunction {
  name: string;
  description: string;
  paramNames: readonly BuiltinParamSpec[];
  fn?: (args: Record<string, unknown>) => unknown;
  lazy?: true;
}

const builtins: BuiltinFunction[] = [
  {
    name: "Count",
    description: "Returns array length",
    paramNames: [{ name: "array" }],
    fn: ({ array }) => (Array.isArray(array) ? array.length : 0),
  },
  {
    name: "First",
    description: "Returns first element of array",
    paramNames: [{ name: "array" }],
    fn: ({ array }) => (Array.isArray(array) ? (array[0] ?? null) : null),
  },
  {
    name: "Last",
    description: "Returns last element of array",
    paramNames: [{ name: "array" }],
    fn: ({ array }) => (Array.isArray(array) ? (array[array.length - 1] ?? null) : null),
  },
  {
    name: "Sum",
    description: "Sum of numeric array",
    paramNames: [{ name: "numbers" }],
    fn: ({ numbers }) => (Array.isArray(numbers) ? sumOf(numbers) : 0),
  },
  {
    name: "Avg",
    description: "Average of numeric array",
    paramNames: [{ name: "numbers" }],
    fn: ({ numbers }) =>
      Array.isArray(numbers) && numbers.length ? sumOf(numbers) / numbers.length : 0,
  },
  {
    name: "Min",
    description: "Minimum value in array",
    paramNames: [{ name: "numbers" }],
    fn: ({ numbers }) =>
      Array.isArray(numbers) && numbers.length
        ? numbers.reduce<number>((acc, b) => Math.min(acc, toNumber(b)), toNumber(numbers[0]))
        : 0,
  },
  {
    name: "Max",
    description: "Maximum value in array",
    paramNames: [{ name: "numbers" }],
    fn: ({ numbers }) =>
      Array.isArray(numbers) && numbers.length
        ? numbers.reduce<number>((acc, b) => Math.max(acc, toNumber(b)), toNumber(numbers[0]))
        : 0,
  },
  {
    name: "Sort",
    description: 'Sort array by field. Direction: "asc" (default) or "desc"',
    paramNames: [{ name: "array" }, { name: "field" }, { name: "direction" }],
    fn: ({ array, field, direction }) => {
      if (!Array.isArray(array)) return array;
      const f = String(field ?? "");
      const desc = String(direction ?? "asc") === "desc";
      return [...array].sort((a, b) => {
        const av = f ? resolveField(a, f) : a;
        const bv = f ? resolveField(b, f) : b;
        const aIsNumeric =
          typeof av === "number" || (typeof av === "string" && !Number.isNaN(Number(av)) && av !== "");
        const bIsNumeric =
          typeof bv === "number" || (typeof bv === "string" && !Number.isNaN(Number(bv)) && bv !== "");
        if (aIsNumeric && bIsNumeric) {
          const diff = toNumber(av) - toNumber(bv);
          return desc ? -diff : diff;
        }
        const cmp = String(av ?? "").localeCompare(String(bv ?? ""));
        return desc ? -cmp : cmp;
      });
    },
  },
  {
    name: "Filter",
    description: "Filter array by field value",
    paramNames: [{ name: "array" }, { name: "field" }, { name: "operator" }, { name: "value" }],
    fn: ({ array, field, operator, value }) => {
      if (!Array.isArray(array)) return [];
      const f = String(field ?? "");
      const o = String(operator ?? "==");
      return array.filter((item) => {
        const v = f ? resolveField(item, f) : item;
        switch (o) {
          case "==":
            // Intentional loose equality per OpenUI 1.0 spec
            // biome-ignore lint/suspicious/noDoubleEquals: spec-defined coercion
            return v == value;
          case "!=":
            // biome-ignore lint/suspicious/noDoubleEquals: spec-defined coercion
            return v != value;
          case ">":
            return toNumber(v) > toNumber(value);
          case "<":
            return toNumber(v) < toNumber(value);
          case ">=":
            return toNumber(v) >= toNumber(value);
          case "<=":
            return toNumber(v) <= toNumber(value);
          case "contains":
            return String(v ?? "").includes(String(value ?? ""));
          default:
            return false;
        }
      });
    },
  },
  {
    name: "Round",
    description: "Round to N decimal places (default 0)",
    paramNames: [{ name: "number" }, { name: "decimals" }],
    fn: ({ number, decimals }) => {
      const d = decimals != null ? toNumber(decimals) : 0;
      const factor = 10 ** d;
      return elementwise(number, (n) => Math.round(n * factor) / factor);
    },
  },
  {
    name: "Abs",
    description: "Absolute value",
    paramNames: [{ name: "number" }],
    fn: ({ number }) => elementwise(number, Math.abs),
  },
  {
    name: "Floor",
    description: "Round down to nearest integer",
    paramNames: [{ name: "number" }],
    fn: ({ number }) => elementwise(number, Math.floor),
  },
  {
    name: "Ceil",
    description: "Round up to nearest integer",
    paramNames: [{ name: "number" }],
    fn: ({ number }) => elementwise(number, Math.ceil),
  },
  {
    name: "Each",
    description:
      "Evaluate template for each element. varName is the loop variable — use it ONLY inside the template expression (inline).",
    paramNames: [{ name: "array" }, { name: "varName" }, { name: "template" }],
    lazy: true,
  },
];

/** All built-in functions by name, in prompt order. */
export const BUILTINS: Record<string, BuiltinFunction> = Object.fromEntries(
  builtins.map((b) => [b.name, b]),
);

/** Maps parser-level action step names → runtime step type values. Single source of truth. */
export const ACTION_STEPS = {
  Run: "run",
  ToAssistant: "continue_conversation",
  OpenUrl: "open_url",
  Set: "set",
  Reset: "reset",
} as const;

const openUrlSchema = {
  type: "object",
  properties: {
    type: { const: "open_url" },
    url: { type: "string" },
  },
  required: ["type", "url"],
};

const toAssistantSchema = {
  type: "object",
  properties: {
    type: { const: "continue_conversation" },
    context: { type: "string" },
  },
  required: ["type"],
};

const actionSchema = {
  anyOf: [
    openUrlSchema,
    toAssistantSchema,
    {
      type: "object",
      properties: {
        type: { type: "string" },
        params: { type: "object" },
      },
      required: ["type"],
    },
  ],
};

/** The action `$defs` of every library. */
export const ACTION_DEFS: Record<string, unknown> = {
  ActionExpression: actionSchema,
  OpenUrl: openUrlSchema,
  ToAssistant: toAssistantSchema,
};

export interface BuiltinStep {
  name: string;
  description: string;
  paramNames: readonly BuiltinParamSpec[];
  step?: (args: Record<string, unknown>) => ActionStep;
  lazy?: true;
}

const builtinSteps: BuiltinStep[] = [
  {
    name: "Run",
    description: "Execute a Mutation or re-fetch a Query (ref must be a declared Query/Mutation)",
    paramNames: [{ name: "ref" }],
    lazy: true,
  },
  {
    name: "ToAssistant",
    description:
      'Send a message to the assistant. Optional context is passed unchanged.',
    paramNames: [{ name: "message" }, { name: "context" }],
    step: ({ message, context }) => ({
      type: ACTION_STEPS.ToAssistant,
      message: String(message ?? ""),
      context: context ?? undefined,
    }),
  },
  {
    name: "OpenUrl",
    description: "Navigate to a URL",
    paramNames: [{ name: "url" }],
    step: ({ url }) => ({ type: ACTION_STEPS.OpenUrl, url: String(url ?? "") }),
  },
  {
    name: "Set",
    description: "Set a $variable to a specific value",
    paramNames: [{ name: "variable" }, { name: "value" }],
    lazy: true,
  },
  {
    name: "Reset",
    description: "Reset $variables to their declared defaults",
    paramNames: [{ name: "variable" }],
    lazy: true,
  },
];

/** All built-in steps by name, in prompt order. */
export const BUILTIN_STEPS: Record<string, BuiltinStep> = Object.fromEntries(
  builtinSteps.map((s) => [s.name, s]),
);

const callDef = (kind: CallDef["kind"], def: BuiltinFunction | BuiltinStep): CallDef => ({
  kind,
  params: def.paramNames.map((p) => ({ name: p.name, required: false })),
  builtin: true,
  ...(def.lazy ? { lazy: true } : {}),
});

/** The built-in functions, steps and Action: the base of every library's call registry. */
export const BUILTIN_CALLS: ReadonlyMap<string, CallDef> = new Map([
  ...builtins.map((b) => [b.name, callDef("function", b)] as const),
  ...builtinSteps.map((s) => [s.name, callDef("action", s)] as const),
  [
    "Action",
    { kind: "action", params: [{ name: "steps", required: true }], builtin: true, lazy: true },
  ],
]);

export function getCallDefs(cat: ParamMap | undefined): ReadonlyMap<string, CallDef> {
  return cat?.callDefs ?? BUILTIN_CALLS;
}

/** True for a built-in function, step, or Action (not a component). */
export function isBuiltin(name: string): boolean {
  return BUILTIN_CALLS.has(name);
}

/** True for a step call: a built-in step, Action, or one of `actions`. */
export function isStep(name: string, actions?: object): boolean {
  return (
    BUILTIN_CALLS.get(name)?.kind === "action" ||
    (!!actions && Object.prototype.hasOwnProperty.call(actions, name))
  );
}

/** Reserved statement-level call names — not builtins, not components */
export const RESERVED_CALLS = { Query: "Query", Mutation: "Mutation" } as const;

export function isReservedCall(name: string): boolean {
  return name in RESERVED_CALLS;
}
