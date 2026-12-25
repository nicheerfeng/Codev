// OpenUI 1.0 interaction fixtures run against Codev's headless zero-zod runtime.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import {
  createGenUiLibrary,
  defineComponent,
  resolveStateField,
  type ActionDef,
  type ActionEvent,
  type ElementNode,
  type Library,
  type LibraryJSONSchema,
  type RendererView,
} from "../core";
import { createHeadlessRenderer } from "./headless";

type Dict = Record<string, unknown>;
type Params = { properties?: Dict };

const FIXTURES = path.join(__dirname, "fixtures/1.0");
const read = (...p: string[]) => fs.readFileSync(path.join(FIXTURES, ...p), "utf8");
const dirs = (...p: string[]) =>
  fs
    .readdirSync(path.join(FIXTURES, ...p), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

const spec = JSON.parse(read("library.json")) as {
  root: string;
  schema: { $defs: Record<string, Params>; actions?: Record<string, { params: Params }> };
  components: Record<string, { signature: string; description: string }>;
};

const library: Library = {
  ...createGenUiLibrary({
    components: Object.entries(spec.components).map(([name, { signature, description }]) => {
      const bindable = new Set([...signature.matchAll(/(\w+)\??: \$binding</g)].map((m) => m[1]));
      const props = Object.keys(spec.schema.$defs[name].properties ?? {}).map((key) => ({
        name: key,
        type: "any",
        optional: true,
        bindable: bindable.has(key),
      }));
      return defineComponent({ name, description, props, component: null });
    }),
    actions: Object.entries(spec.schema.actions ?? {}).map(
      ([name, a]): ActionDef => ({
        name,
        description: "",
        params: Object.keys(a.params.properties ?? {}).map((key) => ({
          name: key,
          type: "any",
          optional: true,
        })),
      }),
    ),
    root: spec.root,
  }),
  toJSONSchema: () => spec.schema as unknown as LibraryJSONSchema,
};

interface Handlers {
  clicks: Map<string, () => unknown>;
  inputs: Map<string, (text: string) => void>;
}

function handlersOf(view: RendererView, root: ElementNode | null): Handlers {
  const handlers: Handlers = { clicks: new Map(), inputs: new Map() };
  const visit = (value: unknown, formName: string | undefined): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, formName);
      return;
    }
    if (!value || typeof value !== "object" || (value as ElementNode).type !== "element") return;
    const node = value as ElementNode;
    const p = node.props;
    const id = node.statementId!;
    switch (node.typeName) {
      case "Form":
        visit(p.children, p.name as string);
        return;
      case "Input": {
        const field = resolveStateField(
          p.name as string,
          p.value,
          view.store,
          view.evaluationContext,
          (fieldName) => view.getFieldValue(formName, fieldName),
          (fieldName, next) => view.setFieldValue(formName, undefined, fieldName, next),
        );
        handlers.inputs.set(id, (text) =>
          field.isReactive
            ? field.setValue(text)
            : view.setFieldValue(formName, "input", p.name as string, text),
        );
        return;
      }
      case "Button":
        handlers.clicks.set(id, () =>
          view.triggerAction(p.label as string, formName, p.action as never),
        );
        return;
      default:
        for (const v of Object.values(p)) visit(v, formName);
    }
  };
  visit(root, undefined);
  return handlers;
}

const json = (v: unknown) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const same = (a: unknown, b: unknown) => isDeepStrictEqual(json(a), json(b));
const str = JSON.stringify;

async function runInteractions(
  program: string,
  { interactions: steps, expected }: { interactions: Dict[]; expected: Dict },
) {
  const events: Dict[] = [];
  const toolCalls: Dict[] = [];
  const tools: Record<string, (args: Dict) => Promise<unknown>> = {};
  const setTool = (name: string, result: unknown) => {
    tools[name] = async (args) => {
      toolCalls.push({ tool: name, args: json(args) });
      return json(result);
    };
  };
  let i = 0;
  for (; i < steps.length && "tool" in steps[i]; i++) {
    setTool(steps[i].tool as string, steps[i].result);
  }

  const renderer = createHeadlessRenderer({
    onAction: (e: ActionEvent) => events.push(e as unknown as Dict),
  });
  const settle = async () => {
    for (let k = 0; k < 5; k++) {
      await new Promise((r) => setTimeout(r, 0));
      await renderer.settled();
    }
  };
  const diffs: string[] = [];
  try {
    renderer.update({ response: program, library, isStreaming: false, toolProvider: tools });
    await settle();
    for (; i < steps.length; i++) {
      const s = steps[i];
      if ("tool" in s) {
        setTool(s.tool as string, s.result);
        continue;
      }
      const { clicks, inputs } = handlersOf(renderer.view()!, renderer.tree()!.root);
      const [id, text] = "type" in s ? (s.type as [string, string]) : [s.click as string, ""];
      const handler = "type" in s ? inputs.get(id) : clicks.get(id);
      if (!handler) {
        diffs.push(`step ${i}: nothing rendered for ${id}`);
        break;
      }
      await handler(text);
      await settle();
    }

    const want = (expected.events as Dict[]) ?? [];
    const eventsOk =
      want.length === events.length &&
      want.every((w, k) => Object.entries(w).every(([key, v]) => same(v, events[k][key])));
    if (!eventsOk) diffs.push(`events: expected ${str(want)}, got ${str(json(events))}`);
    for (const [key, v] of Object.entries((expected.state as Dict) ?? {})) {
      const got = renderer.view()!.store.get(key);
      if (!same(v, got)) diffs.push(`state ${key}: expected ${str(v)}, got ${str(got)}`);
    }
    const calls = toolCalls.filter((c, k) => k === 0 || !same(c, toolCalls[k - 1]));
    if (expected.toolCalls && !same(expected.toolCalls, calls)) {
      diffs.push(`toolCalls: expected ${str(expected.toolCalls)}, got ${str(calls)}`);
    }
  } finally {
    renderer.unmount();
  }
  return diffs;
}

const cases = dirs().flatMap((area) =>
  dirs(area)
    .filter((name) => fs.existsSync(path.join(FIXTURES, area, name, "interactions.json")))
    .map((name) => [area, name] as const),
);

describe("OpenUI 1.0 conformance fixtures (interactions, headless runtime)", () => {
  it("finds the interaction cases", () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  for (const [area, name] of cases) {
    const id = `${area}/${name}#interactions`;
    it(id, async () => {
      const diffs = await runInteractions(
        read(area, name, "input.oui"),
        JSON.parse(read(area, name, "interactions.json")),
      );
      if (diffs.length) expect.fail(`${id}\n  ${diffs.join("\n  ")}`);
    });
  }
});
