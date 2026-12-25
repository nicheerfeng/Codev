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
  sanitizeCanvasData,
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
    expect(codevUiLibrary.buildSignature("ScatterChart")).toContain("ScatterSeries[]");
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
    const children = tree?.props.children as Array<{
      typeName: string;
      props: Record<string, unknown>;
    }>;
    const kpiChildren = children[0].props.children as Array<{ props: Record<string, unknown> }>;
    expect(kpiChildren[0].props.value).toBe(2);
    expect(kpiChildren[1].props.value).toBe(300);
    expect(kpiChildren[2].props.value).toBe(150);
    const listChildren = children[2] as unknown as Array<{
      typeName: string;
      props: Record<string, unknown>;
    }>;
    expect(listChildren.map((n) => n.props.label)).toEqual(["Q1", "Q2"]);
    expect(
      evaluate(
        { k: "StateRef", n: "$region" },
        { getState: (n) => store.get(n) ?? null, resolveRef: () => null },
      ),
    ).toBe("east");
  });

  it("sanitizes Canvas data recursively (preserving arrays/objects) and enforces 512 KB cap", () => {
    const pts = Array.from({ length: 150 }, (_, i) => [5.1 + i * 0.01, 3.5, 1.4, 0.2, i % 3]);
    const ok = sanitizeCanvasData({
      pts,
      x: "pl",
      nested: { ok: true, bad: Number.POSITIVE_INFINITY, fn: () => 1 },
    });
    expect(ok.truncated).toBe(false);
    expect(ok.data?.pts).toHaveLength(150);
    expect(ok.data?.x).toBe("pl");
    expect((ok.data?.nested as Record<string, unknown>).ok).toBe(true);
    expect((ok.data?.nested as Record<string, unknown>).bad).toBeNull();
    expect("fn" in (ok.data?.nested as Record<string, unknown>)).toBe(false);

    const huge = sanitizeCanvasData({ blob: "a".repeat(600 * 1024) });
    expect(huge.truncated).toBe(true);
    expect(huge.data).toBeNull();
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

  it("builds online-capable sandboxed Canvas srcDoc with __CODEV_DATA__, dark class, and error reporter", () => {
    expect(CANVAS_CSP).toContain("script-src 'unsafe-inline' 'unsafe-eval' https:");
    expect(CANVAS_CSP).toContain("connect-src https:");
    expect(CANVAS_CSP).toContain("frame-src 'none'");
    expect(CANVAS_CSP).toContain("form-action 'none'");
    expect(CANVAS_CSP).not.toContain("http://");

    const doc = buildCanvasSrcDoc(
      '<meta http-equiv="refresh" content="0;url=https://evil.test"><div>hi</div>',
      "dark",
      { pts: [[1, 2]], tag: "</script><script>x()" },
    );
    expect(doc).toContain('<html class="dark">');
    expect(doc).toContain("color-scheme:dark");
    expect(doc).toContain("window.__CODEV_DATA__=");
    expect(doc).toContain("[[1,2]]");
    expect(doc).toContain("<\\/script>");
    expect(doc).toContain("codev-genui-canvas-error");
    expect(doc).toContain("codev-genui-canvas-height");
    expect(doc).toContain("codev-genui-canvas-scheme");
    expect(doc).toContain("codev-genui-canvas-data");
    expect(doc).not.toMatch(/http-equiv="refresh"/i);
    expect(doc).toContain("<div>hi</div>");
  });

  it("shows streaming placeholder for Canvas while incomplete and sandboxed iframe once complete", () => {
    const code = [
      "root = Col([canvas])",
      'canvas = Canvas("<div>hello canvas</div>", 180, "Demo Canvas", {pts: [[1, 2], [3, 4]]})',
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
    expect(completeHtml).toContain("[[1,2],[3,4]]");
    expect(completeHtml).not.toContain("allow-same-origin");
  });

  it("renders ScatterChart with both tuple and object points, axis labels, and tooltips", () => {
    const code = [
      'root = Col([chart], "sm")',
      's1 = ScatterSeries("setosa", [[1.4, 0.2, "S1"], [1.5, 0.3, "S2"]])',
      's2 = ScatterSeries("versicolor", [{x: 4.7, y: 1.4, label: "V1"}])',
      'chart = ScatterChart([s1, s2], "花瓣长 (cm)", "花瓣宽 (cm)", "Iris 散点")',
    ].join("\n");

    const html = renderToStaticMarkup(
      <OpenUiBlock code={code} isIncomplete={false} language="openui" />,
    );
    expect(html).toContain("Iris 散点");
    expect(html).toContain("花瓣长 (cm)");
    expect(html).toContain("花瓣宽 (cm)");
    expect(html).toContain("setosa · S1: (1.4, 0.2)");
    expect(html).toContain("versicolor · V1: (4.7, 1.4)");
    expect(html).toContain("<circle");
    expect(html).toContain("max-h-[195px]");
  });

  it("hydrates reactive $var default on Select immediately during initial render", () => {
    const code = [
      'root = Col([ctrl, label], "sm")',
      '$x = "pl"',
      'ctrl = FormControl("X 轴特征", Select("x", [SelectItem("sl", "花萼长"), SelectItem("pl", "花瓣长")], "请选择", null, $x))',
      'label = Text("当前=" + $x)',
    ].join("\n");

    const html = renderToStaticMarkup(
      <OpenUiBlock code={code} isIncomplete={false} language="openui" />,
    );
    expect(html).toContain("当前=pl");
    expect(html).not.toContain('data-placeholder=""');
  });

  it("subscribes reactive store changes cleanly for Select/Input bindings", () => {
    const store = createStore();
    store.initialize({ $x: "pl" }, {});
    let notified = 0;
    const unsub = store.subscribe(() => {
      notified += 1;
    });
    expect(store.get("$x")).toBe("pl");
    store.set("$x", "sw");
    expect(store.get("$x")).toBe("sw");
    expect(notified).toBe(1);
    unsub();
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
