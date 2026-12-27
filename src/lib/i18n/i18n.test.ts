import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getI18nLocale, setI18nLocale } from "./index";
import { ZH_SETTINGS } from "./zhSettings";

function extractInlineKeys(source: string): string[] {
  return [...source.matchAll(/^\s*(?:"([^"]+)"|([A-Za-z0-9_]+))\s*:/gm)].map(
    (match) => match[1] || match[2],
  );
}

describe("i18n settings dictionary", () => {
  afterEach(() => {
    setI18nLocale("zh");
  });

  it("has zero duplicate keys between index.ts and zhSettings.ts", () => {
    const indexPath = path.resolve("src/lib/i18n/index.ts");
    const indexSource = fs.readFileSync(indexPath, "utf8");
    const indexKeys = extractInlineKeys(indexSource);
    const settingsKeys = Object.keys(ZH_SETTINGS);

    const seenIndex = new Set<string>();
    const indexDupes: string[] = [];
    for (const key of indexKeys) {
      if (seenIndex.has(key)) indexDupes.push(key);
      seenIndex.add(key);
    }

    const overlaps = settingsKeys.filter((key) => seenIndex.has(key));
    expect(indexDupes).toEqual([]);
    expect(overlaps).toEqual([]);
  });

  it("switches locale state cleanly", () => {
    expect(getI18nLocale()).toBe("zh");
    setI18nLocale("en");
    expect(getI18nLocale()).toBe("en");
    setI18nLocale("zh");
    expect(getI18nLocale()).toBe("zh");
  });

  it("maps core settings keys to expected Chinese labels", () => {
    expect(ZH_SETTINGS["Agent Settings"]).toBe("Agent 设置");
    expect(ZH_SETTINGS["Agent Enhancements"]).toBe("智能体增强");
    expect(ZH_SETTINGS["Agent Connections"]).toBe("智能体连接");
    expect(ZH_SETTINGS["Environment (+Web)"]).toBe("环境感知（+Web）");
    expect(ZH_SETTINGS["Bot Steward"]).toBe("Bot 管家");
    expect(ZH_SETTINGS["Remote Access"]).toBe("远程连接");
    expect(ZH_SETTINGS.Voice).toBe("语音");
    expect(ZH_SETTINGS["Custom Bot Appearance"]).toBe("自定义 Bot 外观");
    expect(ZH_SETTINGS["Enable built-in Cron"]).toBe("启用内置 Cron");
  });
});
