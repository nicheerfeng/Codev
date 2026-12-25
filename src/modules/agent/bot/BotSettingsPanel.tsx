import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  botAppearanceDelete,
  botAppearanceImportImage,
  botAppearanceImportPetDir,
  botAppearancesDir,
  closeBotFloatWindow,
  isTauri,
  resetBotFloatPosition,
  setBotFloatAlwaysOnTop,
  setBotFloatOrbSize,
} from "@/shared/ipc";
import {
  SettingCard,
  SettingRow,
  writeClipboardText,
} from "@/shared/ui-primitives";
import {
  BUILTIN_APPEARANCES,
  DEFAULT_SPRITE_PALETTE,
  effectiveEntrySize,
  isBuiltinAppearance,
  LIVING_SPRITE_PALETTES,
} from "./appearance";
import { BotOrb } from "./BotOrb";
import { CHIEF_BOT_ID, useBotStore } from "./store";
import type { BotOrbMood } from "./types";

const PREVIEW_MOODS: ReadonlyArray<readonly [BotOrbMood, string]> = [
  ["idle", "空闲"],
  ["working", "运行中"],
  ["alert", "待拍板"],
];

type PromptKey =
  | "protocol"
  | "chief"
  | "project"
  | "projectInit"
  | "projectDistill"
  | "chiefReflect"
  | "heartbeat";

export function BotSettingsPanel() {
  const botConfig = useBotStore((s) => s.botConfig);
  const chiefName = useBotStore((s) => s.bots[CHIEF_BOT_ID]?.displayName);
  const appearancePacks = useBotStore((s) => s.appearancePacks);
  const refreshAppearancePacks = useBotStore((s) => s.refreshAppearancePacks);
  const updateBotConfig = useBotStore((s) => s.updateBotConfig);
  const resetBotPrompts = useBotStore((s) => s.resetBotPrompts);
  const resetFloatPos = useBotStore((s) => s.resetFloatPos);

  const [handoffOpen, setHandoffOpen] = useState(false);
  const [tuningOpen, setTuningOpen] = useState(false);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [openPromptKey, setOpenPromptKey] = useState<PromptKey | null>(null);
  const [previewMood, setPreviewMood] = useState<BotOrbMood>("idle");

  useEffect(() => {
    if (!isTauri()) return;
    void refreshAppearancePacks();
  }, [botConfig.includeCodexPets, refreshAppearancePacks]);

  const selectAppearance = (id: string) => {
    updateBotConfig({ appearanceId: id });
    if (isTauri()) {
      const size = effectiveEntrySize(
        id,
        botConfig.orbSize,
        botConfig.petSize,
        appearancePacks,
      );
      void setBotFloatOrbSize(size).catch(() => {});
    }
  };

  const handleUploadImage = async () => {
    if (!isTauri()) return;
    const selected = await openDialog({
      title: "选择 Bot 外观图片（PNG / WebP / GIF / SVG）",
      multiple: false,
      directory: false,
      filters: [
        {
          name: "图片 / 动图",
          extensions: ["png", "webp", "gif", "jpg", "jpeg", "svg"],
        },
      ],
    });
    if (typeof selected !== "string" || !selected) return;
    try {
      const pack = await botAppearanceImportImage(selected);
      await refreshAppearancePacks();
      updateBotConfig({ appearanceId: pack.id });
      void setBotFloatOrbSize(botConfig.petSize).catch(() => {});
      toast.success(`已导入 Bot 外观：${pack.displayName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportPetDir = async () => {
    if (!isTauri()) return;
    const selected = await openDialog({
      title: "选择桌宠包目录（包含 pet.json 与精灵图）",
      multiple: false,
      directory: true,
    });
    if (typeof selected !== "string" || !selected) return;
    try {
      const pack = await botAppearanceImportPetDir(selected);
      await refreshAppearancePacks();
      updateBotConfig({ appearanceId: pack.id });
      void setBotFloatOrbSize(botConfig.petSize).catch(() => {});
      toast.success(`已导入桌宠包：${pack.displayName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeletePack = async (packId: string, name: string) => {
    try {
      await botAppearanceDelete(packId);
      if (botConfig.appearanceId === packId) {
        updateBotConfig({ appearanceId: "builtin:stellar-core" });
      }
      await refreshAppearancePacks();
      toast.success(`已移除外观：${name}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenAppearanceDir = async () => {
    if (!isTauri()) return;
    try {
      const dir = await botAppearancesDir();
      await revealItemInDir(dir);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const copyText = (text: string, label: string) => {
    void writeClipboardText(text)
      .then(() => toast.success(`已复制${label}`))
      .catch(() => toast.error("复制失败"));
  };

  const activePack = isBuiltinAppearance(botConfig.appearanceId)
    ? undefined
    : appearancePacks.find((p) => p.id === botConfig.appearanceId);
  const isSpritePet = activePack?.kind === "sprite";
  const activeEntrySize = effectiveEntrySize(
    botConfig.appearanceId,
    botConfig.orbSize,
    botConfig.petSize,
    appearancePacks,
  );

  const promptItems: Array<{
    key: PromptKey;
    title: string;
    hint: string;
    value: string;
    onChange: (val: string) => void;
  }> = [
    {
      key: "protocol",
      title: "运行时 <codev-bot> 协议声明",
      hint: "零唤醒白板、多 @ 单跳扇出、免回协议与注意力分级",
      value: botConfig.runtimeProtocolNote,
      onChange: (runtimeProtocolNote) => updateBotConfig({ runtimeProtocolNote }),
    },
    {
      key: "chief",
      title: "总管家 SOUL.md 模板",
      hint: "<appData>/bots/chief/SOUL.md",
      value: botConfig.chiefSoulTemplate,
      onChange: (chiefSoulTemplate) => updateBotConfig({ chiefSoulTemplate }),
    },
    {
      key: "project",
      title: "项目 Bot SOUL.md 模板",
      hint: "<workspace>/.agents/.codev/bot/SOUL.md",
      value: botConfig.projectSoulTemplate,
      onChange: (projectSoulTemplate) => updateBotConfig({ projectSoulTemplate }),
    },
    {
      key: "projectInit",
      title: "项目 Bot 首次初始化提示词",
      hint: "起草三件套并拉人类确认 PROJECT-MAP.md 架构意图蓝图",
      value: botConfig.projectInitPrompt,
      onChange: (projectInitPrompt) => updateBotConfig({ projectInitPrompt }),
    },
    {
      key: "projectDistill",
      title: "项目 Bot 日常 / 06:00 自我蒸馏提示词",
      hint: "同步到预设每日 06:00 自我蒸馏 Cron（先删后写、克制更新）",
      value: botConfig.projectDistillPrompt,
      onChange: (projectDistillPrompt) => updateBotConfig({ projectDistillPrompt }),
    },
    {
      key: "chiefReflect",
      title: "总管家跨项目收菜提示词",
      hint: "同步到总管家每日 06:00 收菜 Cron 与 GLOBAL-PROJECT-MAP.md",
      value: botConfig.chiefReflectPrompt,
      onChange: (chiefReflectPrompt) => updateBotConfig({ chiefReflectPrompt }),
    },
    {
      key: "heartbeat",
      title: "心跳自检默认提示词",
      hint: "同步到所有 Bot 的心跳自检预设 Cron（失败自动告警）",
      value: botConfig.heartbeatPrompt,
      onChange: (heartbeatPrompt) => updateBotConfig({ heartbeatPrompt }),
    },
  ];

  return (
    <section className="space-y-3">
      {/* Primary card: strictly 3 concise rows visible by default */}
      <SettingCard>
        <SettingRow
          htmlFor="bot-enabled-switch"
          title="启用 Bot 管家"
          description="关闭后隐藏入口与绑定菜单，关闭桌面悬浮窗，不注入提示词。"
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
          title="Bot 外观"
          description="上传图片自动居中裁切为圆形按钮；桌宠包校验 pet.json 与透明精灵图网格（兼容 Codex Pets v1/v2）。"
          control={
            isTauri() ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void handleUploadImage()}
                >
                  上传图片…
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void handleImportPetDir()}
                >
                  导入桌宠包…
                </Button>
              </div>
            ) : undefined
          }
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {BUILTIN_APPEARANCES.map((preset) => {
              const active = botConfig.appearanceId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.description}
                  onClick={() => selectAppearance(preset.id)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                    active
                      ? "border-primary/60 bg-accent text-foreground font-medium"
                      : "border-border/70 bg-background/40 text-muted-foreground hover:border-border hover:text-foreground"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            {appearancePacks.map((pack) => {
              const active = botConfig.appearanceId === pack.id;
              return (
                <span
                  key={pack.id}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                    active
                      ? "border-primary/60 bg-accent text-foreground font-medium"
                      : "border-border/70 bg-background/40 text-muted-foreground hover:border-border hover:text-foreground"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => selectAppearance(pack.id)}
                    title={pack.description ?? pack.assetPath}
                    className="max-w-32 truncate"
                  >
                    {pack.displayName}
                  </button>
                  <span className="rounded bg-muted px-1 text-[9px] leading-3.5 text-muted-foreground">
                    {pack.source === "codex"
                      ? "Codex"
                      : pack.kind === "widget"
                        ? "代码皮肤"
                        : pack.kind === "sprite"
                          ? "桌宠"
                          : "图片"}
                  </span>
                  {pack.source === "managed" && (
                    <button
                      type="button"
                      aria-label={`删除 ${pack.displayName}`}
                      onClick={() => void handleDeletePack(pack.id, pack.displayName)}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <HugeiconsIcon icon={Cancel01Icon} size={11} />
                    </button>
                  )}
                </span>
              );
            })}
          </div>
          {(botConfig.appearanceId === "builtin:living-sprite" ||
            botConfig.appearanceId === "builtin:quantum-dots") && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[10.5px] text-muted-foreground">配色主题：</span>
              {LIVING_SPRITE_PALETTES.map((p) => {
                const active =
                  (botConfig.spritePalette ?? DEFAULT_SPRITE_PALETTE) === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => updateBotConfig({ spritePalette: p.id })}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] transition-colors ${
                      active
                        ? "border-primary/60 bg-accent text-foreground font-medium"
                        : "border-border/70 bg-background/40 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="size-2.5 rounded-full border border-black/15"
                      style={{ backgroundColor: p.swatch }}
                    />
                    <span>{p.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </SettingRow>

        <SettingRow
          htmlFor="bot-orb-visible-switch"
          title="桌面悬浮入口"
          description="全局唯一独立透明悬浮窗，可自由拖至桌面任意位置；关闭即销毁窗口，亦可从系统托盘一键显隐。"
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
      </SettingCard>

      {/* Collapsible section 1: auto handoff policy (collapsed by default) */}
      <div className="overflow-hidden rounded-xl border border-border/70 bg-card/40">
        <button
          type="button"
          aria-expanded={handoffOpen}
          onClick={() => setHandoffOpen((v) => !v)}
          className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs transition-colors hover:bg-accent/35"
        >
          <HugeiconsIcon
            icon={handoffOpen ? ArrowDown01Icon : ArrowRight01Icon}
            size={13}
            className="text-muted-foreground"
          />
          <span className="font-medium text-foreground">上下文自动交接（Handoff）</span>
          <span className="ml-auto text-[11px] text-muted-foreground">
            {botConfig.autoHandoff
              ? `已开启 · ${botConfig.handoffThresholdPercent}%`
              : "已关闭"}
          </span>
        </button>
        {handoffOpen && (
          <div className="border-t border-border/60 p-3">
            <SettingCard>
              <SettingRow
                htmlFor="bot-auto-handoff-switch"
                title="达阈值自动交接新对话"
                description="默认开启。当上下文占用达到阈值后，将在本轮回复结束时自动整理交接摘要并无缝延续到新对话。"
                control={
                  <Switch
                    id="bot-auto-handoff-switch"
                    checked={botConfig.autoHandoff}
                    onCheckedChange={(autoHandoff) => updateBotConfig({ autoHandoff })}
                  />
                }
              />
              <SettingRow
                htmlFor="bot-handoff-threshold"
                title="自动交接触发阈值"
                description="推荐 70%：为交接摘要与收尾工作留出充足上下文空间。"
                control={
                  <div className="flex items-center gap-2">
                    <input
                      id="bot-handoff-threshold"
                      type="range"
                      min={50}
                      max={95}
                      step={5}
                      disabled={!botConfig.autoHandoff}
                      value={botConfig.handoffThresholdPercent}
                      onChange={(e) =>
                        updateBotConfig({
                          handoffThresholdPercent: Number(e.target.value),
                        })
                      }
                      className="w-28 accent-primary disabled:opacity-45"
                    />
                    <span className="w-9 text-right font-mono text-[11px] text-muted-foreground">
                      {botConfig.handoffThresholdPercent}%
                    </span>
                  </div>
                }
              />
            </SettingCard>
          </div>
        )}
      </div>

      {/* Collapsible section 2: appearance fine-tuning (collapsed by default) */}
      <div className="overflow-hidden rounded-xl border border-border/70 bg-card/40">
        <button
          type="button"
          aria-expanded={tuningOpen}
          onClick={() => setTuningOpen((v) => !v)}
          className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs transition-colors hover:bg-accent/35"
        >
          <HugeiconsIcon
            icon={tuningOpen ? ArrowDown01Icon : ArrowRight01Icon}
            size={13}
            className="text-muted-foreground"
          />
          <span className="font-medium text-foreground">外观微调</span>
          <span className="ml-auto text-[11px] text-muted-foreground">
            {activeEntrySize}px · 空闲 {Math.round(botConfig.idleOpacity * 100)}%
          </span>
        </button>
        {tuningOpen && (
          <div className="space-y-3 border-t border-border/60 p-3">
            <div className="flex items-center justify-between gap-4 rounded-lg border border-border/60 bg-background/60 px-4 py-3">
              <div className="flex min-w-16 items-center justify-center">
                <BotOrb
                  mode="preview"
                  mood={previewMood}
                  needsYouCount={previewMood === "alert" ? 1 : 0}
                  botName={chiefName}
                  orbSize={botConfig.orbSize}
                  petSize={botConfig.petSize}
                  idleOpacity={botConfig.idleOpacity}
                  appearanceId={botConfig.appearanceId}
                  spritePalette={botConfig.spritePalette}
                  appearancePacks={appearancePacks}
                  onOpen={() => {}}
                />
              </div>
              <div className="flex items-center gap-1">
                {PREVIEW_MOODS.map(([mood, label]) => (
                  <button
                    key={mood}
                    type="button"
                    onClick={() => setPreviewMood(mood)}
                    className={`rounded-md px-2 py-1 text-[11px] ${
                      previewMood === mood
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <SettingCard>
              <SettingRow
                htmlFor="bot-size-range"
                title={isSpritePet ? "桌宠精灵尺寸" : "圆形按钮尺寸"}
                control={
                  <div className="flex items-center gap-2">
                    <input
                      id="bot-size-range"
                      type="range"
                      min={isSpritePet ? 36 : 26}
                      max={isSpritePet ? 64 : 44}
                      step={1}
                      value={isSpritePet ? botConfig.petSize : botConfig.orbSize}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        updateBotConfig(
                          isSpritePet ? { petSize: val } : { orbSize: val },
                        );
                        if (isTauri()) {
                          void setBotFloatOrbSize(
                            isSpritePet
                              ? val
                              : activePack?.kind === "image"
                                ? Math.max(32, val)
                                : val,
                          ).catch(() => {});
                        }
                      }}
                      className="w-28 accent-primary"
                    />
                    <span className="w-9 text-right font-mono text-[11px] text-muted-foreground">
                      {isSpritePet ? botConfig.petSize : botConfig.orbSize}px
                    </span>
                  </div>
                }
              />
              <SettingRow
                htmlFor="bot-idle-opacity"
                title="空闲不透明度"
                control={
                  <div className="flex items-center gap-2">
                    <input
                      id="bot-idle-opacity"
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
                htmlFor="bot-always-on-top-switch"
                title="始终置顶"
                description="保持桌面悬浮窗位于其他窗口上方，可随时在右键菜单切换。"
                control={
                  <Switch
                    id="bot-always-on-top-switch"
                    checked={botConfig.alwaysOnTop}
                    onCheckedChange={(alwaysOnTop) => {
                      updateBotConfig({ alwaysOnTop });
                      if (isTauri()) {
                        void setBotFloatAlwaysOnTop(alwaysOnTop).catch(() => {});
                      }
                    }}
                  />
                }
              />
              <SettingRow
                htmlFor="bot-codex-pets-switch"
                title="自动识别本机 ~/.codex/pets"
                control={
                  <Switch
                    id="bot-codex-pets-switch"
                    checked={botConfig.includeCodexPets}
                    onCheckedChange={(includeCodexPets) =>
                      updateBotConfig({ includeCodexPets })
                    }
                  />
                }
              />
              <SettingRow
                title="快捷操作"
                control={
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        resetFloatPos();
                        if (isTauri()) {
                          void resetBotFloatPosition().catch(() => {});
                        }
                        toast.success("已重置悬浮位置");
                      }}
                    >
                      重置位置
                    </Button>
                    {isTauri() && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void handleOpenAppearanceDir()}
                      >
                        打开外观目录
                      </Button>
                    )}
                  </div>
                }
              />
            </SettingCard>
          </div>
        )}
      </div>

      {/* Collapsible section 2: prompts & protocol declarations (collapsed by default) */}
      <div className="overflow-hidden rounded-xl border border-border/70 bg-card/40">
        <button
          type="button"
          aria-expanded={promptsOpen}
          onClick={() => setPromptsOpen((v) => !v)}
          className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs transition-colors hover:bg-accent/35"
        >
          <HugeiconsIcon
            icon={promptsOpen ? ArrowDown01Icon : ArrowRight01Icon}
            size={13}
            className="text-muted-foreground"
          />
          <span className="font-medium text-foreground">提示词与协议声明</span>
          <span className="ml-auto text-[11px] text-muted-foreground">
            7 项（SOUL / 初始化 / 蒸馏 / 心跳 / 协议）
          </span>
        </button>
        {promptsOpen && (
          <div className="space-y-2 border-t border-border/60 p-3">
            <div className="flex justify-end">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  resetBotPrompts();
                  toast.success("已恢复默认提示词与协议");
                }}
              >
                恢复全部默认
              </Button>
            </div>
            {promptItems.map((item) => {
              const expanded = openPromptKey === item.key;
              return (
                <div
                  key={item.key}
                  className="overflow-hidden rounded-lg border border-border/60 bg-background/50"
                >
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() =>
                      setOpenPromptKey(expanded ? null : item.key)
                    }
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11.5px] hover:bg-accent/35"
                  >
                    <HugeiconsIcon
                      icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
                      size={12}
                      className="text-muted-foreground"
                    />
                    <span className="font-medium text-foreground">{item.title}</span>
                    <span className="ml-auto truncate text-[10px] text-muted-foreground">
                      {item.hint}
                    </span>
                  </button>
                  {expanded && (
                    <div className="space-y-1.5 border-t border-border/50 p-2.5">
                      <Textarea
                        rows={5}
                        value={item.value}
                        onChange={(e) => item.onChange(e.target.value)}
                        className="font-mono text-[11px]!"
                      />
                      <div className="flex justify-end">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => copyText(item.value, item.title)}
                        >
                          复制内容
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
