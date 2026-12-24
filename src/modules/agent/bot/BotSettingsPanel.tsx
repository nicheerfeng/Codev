import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  closeBotFloatWindow,
  isTauri,
  openBotFloatWindow,
} from "@/shared/ipc";
import {
  SettingCard,
  SettingRow,
  SettingSectionHeader,
  writeClipboardText,
} from "@/shared/ui-primitives";
import { BotOrb } from "./BotOrb";
import {
  BOT_ORB_SKINS,
  DEFAULT_CUSTOM_SKIN,
} from "./skins";
import { useBotPrototypeStore } from "./store";
import type { BotOrbMood } from "./types";

const PREVIEW_MOODS: ReadonlyArray<readonly [BotOrbMood, string]> = [
  ["idle", "空闲"],
  ["working", "运行中"],
  ["alert", "待拍板"],
];

export function BotSettingsPanel({
  botFloatOpen = false,
}: {
  botFloatOpen?: boolean;
}) {
  const botConfig = useBotPrototypeStore((s) => s.botConfig);
  const updateBotConfig = useBotPrototypeStore((s) => s.updateBotConfig);
  const updateCustomSkin = useBotPrototypeStore((s) => s.updateCustomSkin);
  const resetBotPrompts = useBotPrototypeStore((s) => s.resetBotPrompts);
  const resetOrbPosition = useBotPrototypeStore((s) => s.resetOrbPosition);
  const [previewMood, setPreviewMood] = useState<BotOrbMood>("idle");
  const [studioOpen, setStudioOpen] = useState(
    botConfig.skinId === "custom",
  );

  const copyText = (text: string, label: string) => {
    void writeClipboardText(text)
      .then(() => toast.success(`已复制${label}`))
      .catch(() => toast.error("复制失败"));
  };

  return (
    <section className="space-y-5">
      <div className="space-y-2.5">
        <SettingSectionHeader
          title="机制总控与单球互斥"
          description="全系统任意时刻只存在 1 个悬浮球：弹出桌面悬浮球时主窗口内球自动隐藏。"
        />
        <SettingCard>
          <SettingRow
            htmlFor="bot-enabled-switch"
            title="启用 Bot 管家机制"
            description="关闭后隐藏悬浮球、关闭桌面悬浮窗，并停止相关提示词与绑定入口注入。"
            control={
              <Switch
                id="bot-enabled-switch"
                checked={botConfig.enabled}
                onCheckedChange={(enabled) => {
                  updateBotConfig({ enabled });
                  if (!enabled && isTauri()) {
                    void closeBotFloatWindow().catch(() => {});
                  }
                }}
              />
            }
          />
          <SettingRow
            htmlFor="bot-orb-visible-switch"
            title="显示悬浮球"
            description="隐藏后仍可通过设置重新唤出，已绑定的 Bot 会话不会丢失。"
            control={
              <Switch
                id="bot-orb-visible-switch"
                disabled={!botConfig.enabled}
                checked={botConfig.orbVisible}
                onCheckedChange={(orbVisible) => {
                  updateBotConfig({ orbVisible });
                  if (!orbVisible && isTauri()) {
                    void closeBotFloatWindow().catch(() => {});
                  }
                }}
              />
            }
          />
          <SettingRow
            title="悬浮位置与桌面模式"
            description={
              botFloatOpen
                ? "当前处于独立桌面悬浮球模式（主窗口内球已自动互斥隐藏）。"
                : "当前处于主窗口应用内单球模式。"
            }
            control={
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    resetOrbPosition();
                    toast.success("已重置悬浮球默认位置");
                  }}
                >
                  重置位置
                </Button>
                {isTauri() && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={!botConfig.enabled || !botConfig.orbVisible}
                    onClick={() => {
                      const action = botFloatOpen
                        ? closeBotFloatWindow()
                        : openBotFloatWindow();
                      void action.catch((err) => toast.error(String(err)));
                    }}
                  >
                    {botFloatOpen ? "收回主窗口" : "弹出桌面悬浮球"}
                  </Button>
                )}
              </div>
            }
          />
        </SettingCard>
      </div>

      <div className="space-y-2.5">
        <SettingSectionHeader
          title="球球外观与自定义开发"
          description="采用注意力精简原则：默认 30px 低饱和星核细线，空闲静默不打扰。"
        />
        <SettingCard>
          <SettingRow
            title="实时交互预览"
            description="移动鼠标体验微视差高光与轨道加速；点击右侧切换三态视觉。"
            control={
              <div className="flex items-center gap-1">
                {PREVIEW_MOODS.map(([mood, label]) => (
                  <button
                    key={mood}
                    type="button"
                    onClick={() => setPreviewMood(mood)}
                    className={`rounded-md px-2 py-1 text-[11px] transition-colors ${
                      previewMood === mood
                        ? "bg-accent text-accent-foreground font-medium"
                        : "text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            }
          >
            <div className="flex h-20 items-center justify-center gap-8 rounded-lg border border-border/60 bg-background/70">
              <BotOrb
                mode="preview"
                mood={previewMood}
                needsYouCount={previewMood === "alert" ? 1 : 0}
                size={botConfig.orbSize}
                idleOpacity={botConfig.idleOpacity}
                skinId={botConfig.skinId}
                customSkin={botConfig.customSkin}
                onOpen={() => {}}
              />
              <div className="text-[11px] leading-relaxed text-muted-foreground">
                <div>
                  当前样式：
                  <span className="text-foreground">
                    {BOT_ORB_SKINS.find((s) => s.id === botConfig.skinId)?.label}
                  </span>
                </div>
                <div>
                  尺寸 <span className="font-mono">{botConfig.orbSize}px</span> ·
                  空闲不透明度{" "}
                  <span className="font-mono">
                    {Math.round(botConfig.idleOpacity * 100)}%
                  </span>
                </div>
              </div>
            </div>
          </SettingRow>

          <SettingRow
            title="预设样式"
            description="选择内置极简几何风格，或切换到「自定义开发」编写专属 SVG。"
          >
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
              {BOT_ORB_SKINS.map((preset) => {
                const active = botConfig.skinId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.description}
                    onClick={() => {
                      updateBotConfig({ skinId: preset.id });
                      if (preset.id === "custom") setStudioOpen(true);
                    }}
                    className={`rounded-md border px-2 py-1.5 text-center text-[11px] transition-colors ${
                      active
                        ? "border-primary/60 bg-accent text-foreground font-medium"
                        : "border-border/70 bg-background/40 text-muted-foreground hover:border-border hover:text-foreground"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </SettingRow>

          <SettingRow
            htmlFor="bot-orb-size-range"
            title="悬浮球尺寸"
            description="默认 30px（精致不挡正文与按钮），范围 26–36px。"
            control={
              <div className="flex items-center gap-2">
                <input
                  id="bot-orb-size-range"
                  type="range"
                  min={26}
                  max={36}
                  step={1}
                  value={botConfig.orbSize}
                  onChange={(e) =>
                    updateBotConfig({ orbSize: Number(e.target.value) })
                  }
                  className="w-28 accent-primary"
                />
                <span className="w-9 text-right font-mono text-[11px] text-muted-foreground">
                  {botConfig.orbSize}px
                </span>
              </div>
            }
          />

          <SettingRow
            htmlFor="bot-orb-opacity-range"
            title="空闲不透明度"
            description="无任务且无待拍板时降低视觉存在感，悬停自动恢复 100%。"
            control={
              <div className="flex items-center gap-2">
                <input
                  id="bot-orb-opacity-range"
                  type="range"
                  min={35}
                  max={100}
                  step={1}
                  value={Math.round(botConfig.idleOpacity * 100)}
                  onChange={(e) =>
                    updateBotConfig({
                      idleOpacity: Number(e.target.value) / 100,
                    })
                  }
                  className="w-28 accent-primary"
                />
                <span className="w-9 text-right font-mono text-[11px] text-muted-foreground">
                  {Math.round(botConfig.idleOpacity * 100)}%
                </span>
              </div>
            }
          />

          <SettingRow
            title="自定义皮肤开发参数"
            description="可自由调整中心色、轨道色、表面底色，以及 viewBox 24×24 内嵌 SVG 片段。"
            control={
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setStudioOpen((v) => !v)}
                >
                  {studioOpen ? "收起" : "展开"}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    updateCustomSkin({ ...DEFAULT_CUSTOM_SKIN });
                    toast.success("已重置自定义皮肤参数");
                  }}
                >
                  恢复默认
                </Button>
              </div>
            }
          >
            {studioOpen && (
              <div className="space-y-2.5 rounded-lg border border-border/60 bg-background/50 p-3">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <label className="space-y-1 text-[11px] text-muted-foreground">
                    <span>图标强调色</span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="color"
                        value={botConfig.customSkin.accentColor}
                        onChange={(e) =>
                          updateCustomSkin({ accentColor: e.target.value })
                        }
                        className="h-7 w-7 cursor-pointer rounded border border-border bg-transparent p-0.5"
                      />
                      <Input
                        value={botConfig.customSkin.accentColor}
                        onChange={(e) =>
                          updateCustomSkin({ accentColor: e.target.value })
                        }
                        className="h-7 font-mono text-[11px]!"
                      />
                    </div>
                  </label>
                  <label className="space-y-1 text-[11px] text-muted-foreground">
                    <span>轨道环颜色</span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="color"
                        value={botConfig.customSkin.ringColor}
                        onChange={(e) =>
                          updateCustomSkin({ ringColor: e.target.value })
                        }
                        className="h-7 w-7 cursor-pointer rounded border border-border bg-transparent p-0.5"
                      />
                      <Input
                        value={botConfig.customSkin.ringColor}
                        onChange={(e) =>
                          updateCustomSkin({ ringColor: e.target.value })
                        }
                        className="h-7 font-mono text-[11px]!"
                      />
                    </div>
                  </label>
                  <label className="space-y-1 text-[11px] text-muted-foreground">
                    <span>球体底色</span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="color"
                        value={botConfig.customSkin.surfaceColor}
                        onChange={(e) =>
                          updateCustomSkin({ surfaceColor: e.target.value })
                        }
                        className="h-7 w-7 cursor-pointer rounded border border-border bg-transparent p-0.5"
                      />
                      <Input
                        value={botConfig.customSkin.surfaceColor}
                        onChange={(e) =>
                          updateCustomSkin({ surfaceColor: e.target.value })
                        }
                        className="h-7 font-mono text-[11px]!"
                      />
                    </div>
                  </label>
                </div>
                <label className="block space-y-1 text-[11px] text-muted-foreground">
                  <span>内嵌 SVG 片段（自动清洗 script / 事件属性，支持 currentColor）</span>
                  <Textarea
                    rows={4}
                    value={botConfig.customSkin.customSvg}
                    onChange={(e) =>
                      updateCustomSkin({ customSvg: e.target.value })
                    }
                    className="font-mono text-[11px]!"
                  />
                </label>
              </div>
            )}
          </SettingRow>
        </SettingCard>
      </div>

      <div className="space-y-2.5">
        <SettingSectionHeader
          title="提示词与防死循环协议声明"
          description="Stage 1 将把下列模板自动初始化到各 Bot Home 的 SOUL.md，并由 Host 动态注入运行时协议。"
        />
        <SettingCard>
          <SettingRow
            title="运行时 <codev-bot> 协议声明"
            description="约束零唤醒白板、多 @ 单跳扇出、免回协议与注意力分级。"
            control={
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    copyText(botConfig.runtimeProtocolNote, "运行时协议声明")
                  }
                >
                  复制
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    resetBotPrompts();
                    toast.success("已恢复默认提示词与协议声明");
                  }}
                >
                  恢复全部默认
                </Button>
              </div>
            }
          >
            <Textarea
              rows={5}
              value={botConfig.runtimeProtocolNote}
              onChange={(e) =>
                updateBotConfig({ runtimeProtocolNote: e.target.value })
              }
              className="font-mono text-[11px]!"
            />
          </SettingRow>

          <SettingRow
            title="总管家 SOUL.md 模板"
            description="默认路径：<appData>/bots/chief/SOUL.md"
            control={
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() =>
                  copyText(botConfig.chiefSoulTemplate, "总管家模板")
                }
              >
                复制
              </Button>
            }
          >
            <Textarea
              rows={5}
              value={botConfig.chiefSoulTemplate}
              onChange={(e) =>
                updateBotConfig({ chiefSoulTemplate: e.target.value })
              }
              className="font-mono text-[11px]!"
            />
          </SettingRow>

          <SettingRow
            title="项目 Bot SOUL.md 模板"
            description="默认路径：<workspace>/.agents/.codev/bot/SOUL.md"
            control={
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() =>
                  copyText(botConfig.projectSoulTemplate, "项目 Bot 模板")
                }
              >
                复制
              </Button>
            }
          >
            <Textarea
              rows={5}
              value={botConfig.projectSoulTemplate}
              onChange={(e) =>
                updateBotConfig({ projectSoulTemplate: e.target.value })
              }
              className="font-mono text-[11px]!"
            />
          </SettingRow>
        </SettingCard>
      </div>
    </section>
  );
}
