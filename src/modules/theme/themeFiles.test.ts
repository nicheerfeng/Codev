import { describe, expect, it } from "vitest";
import { parseThemeFile, starterTheme } from "./themeFiles";

describe("themeFiles", () => {
  it("starterTheme passes theme validation and serializes into parseThemeFile", () => {
    const theme = starterTheme();
    const parsed = parseThemeFile(JSON.stringify(theme));
    expect(parsed).toEqual({ ok: true, theme });
    expect(theme.variants.dark?.terminal).toMatchObject({
      fontFamily: "JetBrains Mono",
      fontWeight: "normal",
      fontSize: 14,
    });
  });

  it("parseThemeFile rejects invalid JSON syntax and malformed theme payloads", () => {
    expect(parseThemeFile("{not-json")).toMatchObject({ ok: false });
    expect(parseThemeFile(JSON.stringify({ id: "", name: "Bad" }))).toMatchObject({
      ok: false,
    });
  });
});
