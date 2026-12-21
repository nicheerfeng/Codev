import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { webcrypto } from "node:crypto";
import type { BrowserTask } from "@/shared/host-rpc";
import { projectBrowserTasks, updateBrowserView, useBrowserView } from "./store";

vi.mock("@/shared/ipc", () => ({
  browserControl: vi.fn(),
  browserExcerpt: vi.fn(),
  browserTabReady: vi.fn(),
  browserTasks: vi.fn(),
}));
const script = (file: string) => readFileSync(`src-tauri/src/modules/browser/${file}.js`, "utf8");
const source = `(${script("page")})(request,${script("observation")})`;
function fixture() {
  const button = {
    localName: "button", innerText: "发布", isConnected: true, name: "publish",
    getAttribute: () => null, closest: () => null, matches: () => false,
    checkVisibility: () => true, getClientRects: () => [{}], contains: (el: unknown) => el === button,
    getBoundingClientRect: () => ({left: 0, top: 5, right: 100, bottom: 55, width: 100, height: 50}),
  };
  const body = {innerText: "文章"};
  const second = {...button, closest: () => true, innerText: "密码"};
  const doc = {
    documentElement: {scrollWidth:1200, scrollHeight:600},
    body, hidden: true, title: "演示", elementFromPoint: () => button,
    querySelectorAll: () => [button, second],
  };
  const context = createContext({document:doc, crypto:webcrypto, innerWidth:800, innerHeight:600, scrollX:0, scrollY:0,
    getComputedStyle: () => ({cursor:"pointer"}),
    location:{protocol:"https:", origin:"https://example.org", pathname:"/a",href:"https://example.org/a?q=hidden"}});
  const run = (op: string, target?: string, phase?: string, generation = "one") => {
    context.request = {op, target, phase, generation, action:"step"};
    return runInContext(source,context);
  };
  return {run,button,body,doc};
}

describe("desktop browser isolated world", () => {
  it("finds and reveals an offscreen custom login control with full permissions", async () => {
    const {run,button,doc} = fixture();
    let left = 950;
    Object.assign(button, {localName:"div", innerText:"登录", textContent:"登录",
      getBoundingClientRect: () => ({left, right:left+100, top:5, bottom:55, width:100, height:50}),
      scrollIntoView: () => { left = 550; },
    });
    doc.querySelectorAll = () => [button];
    expect((await run("snapshot")).controls).toHaveLength(0);
    expect((await run("click","登录","prepare")).error).toContain("INVALID_REF");
    const result = await run("find","登录");
    expect(result).toMatchObject({status:"found",matches:[{inViewport:false}],viewport:{pageWidth:1200}});
    const ref = result.matches[0].ref;
    expect((await run("click",ref,"prepare")).error).toContain("OUT_OF_VIEW");
    expect(await run("reveal",ref)).toMatchObject({inViewport:true});
    expect((await run("click",ref,"prepare")).policy).toBe("allow");
  });
  it("returns distinct same-name candidates instead of choosing one", async () => {
    const {run,button,doc} = fixture();
    Object.assign(button,{textContent:"发布"});
    Object.assign(doc,{querySelectorAll: () => [button,{...button}]});
    const result = await run("find","发布");
    expect(result.status).toBe("multiple");
    expect(result.matches[0].ref).not.toBe(result.matches[1].ref);
  });
  it("reuses live refs, excludes secrets and invalidates refs across grants", async () => {
    const {run,body} = fixture();
    const page = await run("snapshot");
    expect(page.page).toBe("https://example.org/a");
    expect(page.controls).toHaveLength(2);
    const ref = page.controls[0].ref;
    body.innerText = "文章更新";
    expect(await run("delta")).toMatchObject({full:false,added:[],removed:[],textChanged:true});
    expect(await run("inspect",ref)).toMatchObject({name:"发布"});
    expect((await run("click",ref,"prepare","two")).error).toContain("snapshot");
  });
  it("rejects target replacement after approval, even when hidden", async () => {
    const {run,button} = fixture();
    const ref = (await run("snapshot")).controls[0].ref;
    expect((await run("click",ref,"prepare")).policy).toBe("allow");
    expect(await run("click",ref,"point")).toMatchObject({x:50,y:30});
    button.innerText = "删除";
    expect((await run("click",ref,"commit")).error).toContain("snapshot");
  });
  it("does not report unchanged DOM as a verified write",async () => {
    const {run} = fixture();
    const ref = (await run("snapshot")).controls[0].ref;
    await run("click",ref,"prepare");
    await run("click",ref,"commit");
    expect((await run("effects")).outcome).toBe("unverified");
  });
  it("unrelated text updates cannot release the write guard", async () => {
    const {run,body} = fixture();
    const ref = (await run("snapshot")).controls[0].ref;
    await run("click",ref,"prepare");
    await run("click",ref,"commit");
    body.innerText = "页面时钟更新";
    expect(await run("effects")).toMatchObject({outcome:"changed",targetChanged:false});
  });
  it("reports blocker info when occluded and checks wait/point guard", async () => {
    const {run,button,doc} = fixture();
    const ref = (await run("snapshot")).controls[0].ref;
    const modal = {localName:"div", innerText:"确认弹窗", getAttribute:()=>"dialog", contains:()=>false};
    doc.elementFromPoint = () => modal as unknown as typeof button;
    const occluded = await run("click", ref, "prepare");
    expect(occluded.error).toContain("OCCLUDED");
    expect(occluded.error).toContain("dialog");
    expect((await run("check_wait", undefined, undefined, "one")).matched).toBe(false);
    // Coordinate click is allowed by default without interactive approval gate.
    doc.elementFromPoint = () => ({...button, closest:()=>true, innerText:"密码"}) as unknown as typeof button;
    const ctxObj = {op:"prepare_point", x:20, y:20, button:"left", generation:"one", action:"step"};
    const ptRes = await (async () => {
      const c = createContext({document:doc, crypto:webcrypto, innerWidth:800, innerHeight:600, scrollX:0, scrollY:0,
        getComputedStyle: () => ({cursor:"pointer"}),
        location:{protocol:"https:", origin:"https://example.org", pathname:"/a", href:"https://example.org/a"},
        request: ctxObj});
      return runInContext(source, c);
    })();
    expect(ptRes.policy).toBe("allow");
  });
  it("leaving a followed tab never retargets the agent", () => {
    const task = {id:"task",workingTab:7} as BrowserTask;
    useBrowserView.setState({tasks:[task],viewed:7,follow:task.id});
    updateBrowserView([],null);
    expect(useBrowserView.getState().follow).toBeNull();
    expect(task.workingTab).toBe(7);
    projectBrowserTasks([{...task,workingTab:8}]);
    expect(useBrowserView.getState().viewed).toBeNull();
    projectBrowserTasks([]);
  });
});
