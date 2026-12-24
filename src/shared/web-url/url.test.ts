import { describe, expect, it } from "vitest";
import { normalizeWebUrl, webHostLabel, webTabTitle } from "./url";

describe("web url helpers", () => {
  it("normalizes localhost and bare ports to http and domains to https", () => {
    expect(normalizeWebUrl("127.0.0.1:3838")).toBe("http://127.0.0.1:3838/");
    expect(normalizeWebUrl("localhost:8000/app")).toBe(
      "http://localhost:8000/app",
    );
    expect(normalizeWebUrl("192.168.1.20:3838")).toBe(
      "http://192.168.1.20:3838/",
    );
    expect(normalizeWebUrl("app.example.com/report")).toBe(
      "https://app.example.com/report",
    );
    expect(normalizeWebUrl("http://docs.internal/")).toBe(
      "http://docs.internal/",
    );
  });

  it("rejects empty strings and non-http schemes", () => {
    expect(normalizeWebUrl("")).toBeNull();
    expect(normalizeWebUrl("   ")).toBeNull();
    expect(normalizeWebUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeWebUrl("file:///C:/test.html")).toBeNull();
    expect(normalizeWebUrl("data:text/html,hi")).toBeNull();
  });

  it("derives readable tab titles and host labels", () => {
    expect(webTabTitle("http://127.0.0.1:3838/")).toBe("127.0.0.1:3838");
    expect(webTabTitle("https://app.example.com/app/")).toBe(
      "app.example.com/app",
    );
    expect(webHostLabel("http://127.0.0.1:3838/app")).toBe("127.0.0.1:3838");
  });
});
