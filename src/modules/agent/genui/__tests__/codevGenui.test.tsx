import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  buildCanvasSrcDoc,
  CANVAS_CSP,
  codevUiLibrary,
  GENUI_COMPONENT_SPECS,
  OpenUiBlock,
  sanitizeSvgMarkup,
} from "../index";
import { createParser, createStore, evaluate, evaluateRoot } from "../core";

describe("Codev OpenUI catalog & security", () => {
  it("generates JSON schema with all components and custom actions", () => {
    const schema = codevUiLibrary.toJSONSchema();
    for (const spec of GENUI_COMPONENT_SPECS) {
      expect(schema.$defs?.[spec.name]).toBeDefined();
    }
    expect(schema.actions?.OpenFile).toBeDefined();
    expect(schema.actions?.Copy).toBeDefined();
    expect(codevUiLibrary.buildSignature("Slider")).toContain("$binding<number>");
    expect(codevUiLibrary.buildSignature("Select")).toContain("$binding<string>");
  });

  it("parses and evaluates @Filter, @Sum, @Avg, @Each against codevUiLibrary", () => {
    const program = [
      'root = Col([kpis, chart, list], "md")',
      '$region = "east"',
      'rows = [{region: "east", q: "Q1", v: 100}, {region: "east", q: "Q2", v: 200}, {region: "west", q: "Q1", v: 50}]',
      'filtered = @Filter(rows, "region", "==", $region)',
      'kpis = Grid([Metric("Count", @Count(filtered)), Metric("Sum", @Sum(filtered.v)), Metric("Avg", @Avg(filtered.v))], 3)',
      'chart = BarChart(filtered.q, [Series("V", filtered.v)], "Trend")',
      'list = @Each(filtered, "r", Badge(r.q))',
    ].join("\n");

    const result = createParser(codevUiLibrary.toJSONSchema(), codevUiLibrary.root).parse(program);
    expect(result.meta.errors).toEqual([]);
    const store = createStore();
    store.initialize(result.stateDeclarations ?? {}, {});
    const tree = evaluateRoot(result, {
      ctx: {
        getState: (n) => store.get(n) ?? null,
        resolveRef: () => null,
      },
      library: codevUiLibrary,
      store,
    });
    expect(tree?.typeName).toBe("Col");
    const children = tree?.props.children as Array<{ typeName: string; props: Record<string, unknown> }>;
    const kpiChildren = children[0].props.children as Array<{ props: Record<string, unknown> }>;
    expect(kpiChildren[0].props.value).toBe(2);
    expect(kpiChildren[1].props.value).toBe(300);
    expect(kpiChildren[2].props.value).toBe(150);
    const listChildren = children[2] as unknown as Array<{ typeName: string; props: Record<string, unknown> }>;
    expect(listChildren.map((n) => n.props.label)).toEqual(["Q1", "Q2"]);
    expect(evaluate({ k: "StateRef", n: "$region" }, { getState: (n) => store.get(n) ?? null, resolveRef: () => null })).toBe("east");
  });

  it("sanitizes unsafe SVG elements, handlers, and URIs", () => {
    const dirty = [
      '<rect x="0" y="0" width="10" height="10" onclick="alert(1)" />',
      '<script>alert("xss")</script>',
      '<foreignObject width="10" height="10"><div>bad</div></foreignObject>',
      '<iframe src="https://evil.test"></iframe>',
      '<a href="javascript:alert(1)"><circle cx="5" cy="5" r="3" /></a>',
      '<image xlink:href="data:text/html,<script>1</script>" />',
    ].join("");
    const clean = sanitizeSvgMarkup(dirty);
    expect(clean).toContain("<rect");
    expect(clean).toContain("<circle");
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/<foreignObject/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).not.toMatch(/onclick=/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/data:text\/html/i);
  });

  it("builds online-capable sandboxed Canvas srcDoc without plain HTTP loopback", () => {
    expect(CANVAS_CSP).toContain("script-src 'unsafe-inline' 'unsafe-eval' https:");
    expect(CANVAS_CSP).toContain("connect-src https:");
    expect(CANVAS_CSP).toContain("frame-src 'none'");
    expect(CANVAS_CSP).toContain("form-action 'none'");
    expect(CANVAS_CSP).not.toContain("http://");

    const doc = buildCanvasSrcDoc(
      '<meta http-equiv="refresh" content="0;url=https://evil.test"><div>hi</div>',
      "dark",
    );
    expect(doc).toContain("color-scheme:dark");
    expect(doc).toContain("codev-genui-canvas-height");
    expect(doc).toContain("codev-genui-canvas-scheme");
    expect(doc).not.toMatch(/http-equiv="refresh"/i);
    expect(doc).toContain("<div>hi</div>");
  });

  it("shows streaming placeholder for Canvas while incomplete and sandboxed iframe once complete", () => {
    const code = [
      'root = Col([canvas])',
      'canvas = Canvas("<div>hello canvas</div>", 180, "Demo Canvas")',
    ].join("\n");

    const streamingHtml = renderToStaticMarkup(
      <OpenUiBlock code={code} isIncomplete={true} language="openui" />,
    );
    expect(streamingHtml).toContain("绘制中…");
    expect(streamingHtml).toContain("画布代码流式生成中");
    expect(streamingHtml).not.toContain("<iframe");

    const completeHtml = renderToStaticMarkup(
      <OpenUiBlock code={code} isIncomplete={false} language="openui" />,
    );
    expect(completeHtml).toContain("交互视图");
    expect(completeHtml).toContain("<iframe");
    expect(completeHtml).toContain('sandbox="allow-scripts"');
    expect(completeHtml).not.toContain("allow-same-origin");
  });

  it("falls back to source view when program has no valid root", () => {
    const invalid = "this is not valid openui syntax";
    const html = renderToStaticMarkup(
      <OpenUiBlock code={invalid} isIncomplete={false} language="openui" />,
    );
    expect(html).toContain("源码回退");
    expect(html).toContain("this is not valid openui syntax");
  });

  it("contains zero telemetry, zod, or allow-same-origin references in genui runtime code", () => {
    const root = path.resolve(__dirname, "..");
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "__tests__") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
      }
      return out;
    };
    const offenders: string[] = [];
    for (const file of walk(root)) {
      const txt = fs.readFileSync(file, "utf8");
      if (/from\s+["']zod|posthog|telemetry|allow-same-origin/i.test(txt)) {
        offenders.push(path.relative(root, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
