import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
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
  closeBotFloatWindow,
  isTauri,
  setBotFloatAlwaysOnTop,
  setBotFloatOrbSize,
} from "@/shared/ipc";
import {
  SettingCard,
  SettingDisclosure,
  SettingRow,
  SettingSegmentedControl,
  SettingSlider,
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

  const copyText = (text: string, label: string) => {
    void writeClipboardText(text)
      .then(() => toast.success(`已复制${label}`))
      .catch(() => toast.error("复制失败"));
  };

  const activePack = isBuiltinAppearance(botConfig.appearanceId)
    ? undefined
    : appearancePacks.find((p) => p.id === botConfig.appearanceId);
  const isSpritePet = activePack?.kind === "sprite";
  const usesPetSize = botConfig.appearanceId === "builtin:daoge" || isSpritePet;
  const activeEntrySize = effectiveEntrySize(
    botConfig.appearanceId,
    botConfig.orbSize,
    botConfig.petSize,
    appearancePacks,
  );

  const promptItems: Array<{
    key: PromptKey;
    title: string;
    path?: string;
    value: string;
    onChange: (val: string) => void;
  }> = [
    {
      key: "protocol",
      title: "运行时 <codev-bot> 协议声明",
      value: botConfig.runtimeProtocolNote,
      onChange: (runtimeProtocolNote) => updateBotConfig({ runtimeProtocolNote }),
    },
    {
      key: "chief",
      title: "总管家 SOUL.md 模板",
      path: "<appData>/bots/chief/SOUL.md",
      value: botConfig.chiefSoulTemplate,
      onChange: (chiefSoulTemplate) => updateBotConfig({ chiefSoulTemplate }),
    },
    {
      key: "project",
      title: "项目 Bot SOUL.md 模板",
      path: "<workspace>/.agents/.codev/bot/SOUL.md",
      value: botConfig.projectSoulTemplate,
      onChange: (projectSoulTemplate) => updateBotConfig({ projectSoulTemplate }),
    },
    {
      key: "projectInit",
      title: "项目 Bot 首次初始化提示词",
      value: botConfig.projectInitPrompt,
      onChange: (projectInitPrompt) => updateBotConfig({ projectInitPrompt }),
    },
    {
      key: "projectDistill",
      title: "项目 Bot 日常 / 06:00 自我蒸馏提示词",
      value: botConfig.projectDistillPrompt,
      onChange: (projectDistillPrompt) => updateBotConfig({ projectDistillPrompt }),
    },
    {
      key: "chiefReflect",
      title: "总管家跨项目收菜提示词",
      value: botConfig.chiefReflectPrompt,
      onChange: (chiefReflectPrompt) => updateBotConfig({ chiefReflectPrompt }),
    },
    {
      key: "heartbeat",
      title: "心跳自检默认提示词",
      value: botConfig.heartbeatPrompt,
      onChange: (heartbeatPrompt) => updateBotConfig({ heartbeatPrompt }),
    },
  ];

  return (
    <section className="space-y-3">
      {/* Primary card: strictly 2 concise rows visible by default */}
      <SettingCard>
        <SettingRow
          htmlFor="bot-enabled-switch"
          title="启用 Bot 管家"
          control={
            <Switch
              id="bot-enabled-switch"
              checked={botConfig.enabled}
              onCheckedChange={(enabled) => {
                if (enabled) {
                  updateBotConfig({ enabled: true, orbVisible: true });
                } else {
                  updateBotConfig({ enabled: false });
                  if (isTauri()) {
                    void closeBotFloatWindow().catch(() => {});
                  }
                }
              }}
            />
          }
        />

        <SettingRow title="Bot 形象">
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
              <span className="text-[11px] text-muted-foreground">配色主题：</span>
              {LIVING_SPRITE_PALETTES.map((p) => {
                const active =
                  (botConfig.spritePalette ?? DEFAULT_SPRITE_PALETTE) === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => updateBotConfig({ spritePalette: p.id })}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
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
      </SettingCard>

      {/* Collapsible section 1: custom Bot appearance */}
      <SettingDisclosure
        title="自定义 Bot 外观"
        summary={`${activeEntrySize}px · 空闲 ${Math.round(botConfig.idleOpacity * 100)}%${botConfig.orbVisible ? "" : " · 悬浮已关闭"}`}
      >
        <div className="flex items-center justify-between gap-4 bg-muted/15 px-3.5 py-2.5">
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
          <SettingSegmentedControl
            value={previewMood}
            onChange={setPreviewMood}
            options={PREVIEW_MOODS.map(([mood, label]) => ({
              value: mood,
              label,
            }))}
          />
        </div>

        {isTauri() && (
          <SettingRow
            title="导入自定义外观"
            control={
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
            }
          />
        )}

        <SettingRow
          htmlFor="bot-size-range"
          title="桌宠尺寸"
          control={
            <SettingSlider
              id="bot-size-range"
              min={usesPetSize ? 36 : 26}
              max={usesPetSize ? 64 : 44}
              step={1}
              value={usesPetSize ? botConfig.petSize : botConfig.orbSize}
              formatValue={(val) => `${val}px`}
              onChange={(val) => {
                updateBotConfig(
                  usesPetSize ? { petSize: val } : { orbSize: val },
                );
              }}
            />
          }
        />
        <SettingRow
          htmlFor="bot-idle-opacity"
          title="桌宠空闲透明度"
          control={
            <SettingSlider
              id="bot-idle-opacity"
              min={35}
              max={100}
              step={1}
              value={Math.round(botConfig.idleOpacity * 100)}
              formatValue={(val) => `${val}%`}
              onChange={(val) =>
                updateBotConfig({
                  idleOpacity: val / 100,
                })
              }
            />
          }
        />
        <SettingRow
          htmlFor="bot-always-on-top-switch"
          title="始终置顶"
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
      </SettingDisclosure>

      {/* Collapsible section 2: auto handoff policy */}
      <SettingDisclosure
        title="上下文自动交接（Handoff）"
        summary={
          botConfig.autoHandoff
            ? `已开启 · ${botConfig.handoffThresholdPercent}%`
            : "已关闭"
        }
      >
        <SettingRow
          htmlFor="bot-auto-handoff-switch"
          title="达阈值自动交接新对话"
          info="达到阈值后自动生成摘要并续接新对话"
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
          info="推荐 70%"
          control={
            <SettingSlider
              id="bot-handoff-threshold"
              min={50}
              max={95}
              step={5}
              disabled={!botConfig.autoHandoff}
              value={botConfig.handoffThresholdPercent}
              formatValue={(val) => `${val}%`}
              onChange={(handoffThresholdPercent) =>
                updateBotConfig({ handoffThresholdPercent })
              }
            />
          }
        />
      </SettingDisclosure>

      {/* Collapsible section 3: prompts & protocol declarations */}
      <SettingDisclosure
        title="提示词与协议声明"
        headerActions={(open) =>
          open ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                resetBotPrompts();
                toast.success("已恢复默认提示词与协议");
              }}
            >
              恢复默认
            </Button>
          ) : null
        }
      >
        {promptItems.map((item) => {
          const expanded = openPromptKey === item.key;
          return (
            <div key={item.key}>
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setOpenPromptKey(expanded ? null : item.key)}
                className="flex min-h-[38px] w-full items-center gap-2 px-3.5 py-1.5 text-left text-[12px] transition-colors hover:bg-accent/25"
              >
                <HugeiconsIcon
                  icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
                  size={12}
                  className="shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {item.title}
                </span>
              </button>
              {expanded && (
                <div className="space-y-1.5 bg-muted/15 px-3.5 py-2.5">
                  {item.path && (
                    <code className="block truncate font-mono text-[11px] text-muted-foreground/75">
                      {item.path}
                    </code>
                  )}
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
      </SettingDisclosure>
    </section>
  );
}
