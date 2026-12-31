import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  botAppearanceDelete,
  botAppearanceImportImage,
  botAppearanceImportPetDir,
  closeBotFloatWindow,
  emitTauriEventTo,
  isTauri,
  setBotFloatAlwaysOnTop,
  setBotFloatOrbSize,
  TAURI_EVENTS,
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
  findBuiltinAppearance,
  resolvePaletteOptions,
} from "@/shared/bot-orb";
import { BotOrb } from "./BotOrb";
import { CHIEF_BOT_ID, useBotStore } from "./store";
import type { BotOrbMood } from "./types";

const PREVIEW_MOODS: ReadonlyArray<readonly [BotOrbMood, string]> = [
  ["idle", "Idle"],
  ["working", "Running"],
  ["alert", "Needs decision"],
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
  const t = useT();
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
      if (botConfig.orbVisible) {
        // Explicitly push sync even when re-selecting the same id (no `storage` event fires).
        void emitTauriEventTo("bot-float", TAURI_EVENTS.botUiSync, {
          appearanceId: id,
        }).catch(() => {});
      }
      void setBotFloatOrbSize(size).catch(() => {});
    }
  };

  const handleUploadImage = async () => {
    if (!isTauri()) return;
    const selected = await openDialog({
      title: t("Select Bot avatar image (PNG / WebP / GIF / SVG)"),
      multiple: false,
      directory: false,
      filters: [
        {
          name: t("Images / Animations"),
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
      toast.success(
        t("Bot appearance imported: {name}").replace("{name}", pack.displayName),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportPetDir = async () => {
    if (!isTauri()) return;
    const selected = await openDialog({
      title: t("Select pet pack folder (with pet.json and sprites)"),
      multiple: false,
      directory: true,
    });
    if (typeof selected !== "string" || !selected) return;
    try {
      const pack = await botAppearanceImportPetDir(selected);
      await refreshAppearancePacks();
      updateBotConfig({ appearanceId: pack.id });
      void setBotFloatOrbSize(botConfig.petSize).catch(() => {});
      toast.success(
        t("Pet pack imported: {name}").replace("{name}", pack.displayName),
      );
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
      toast.success(t("Appearance removed: {name}").replace("{name}", name));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const copyText = (text: string, label: string) => {
    void writeClipboardText(text)
      .then(() => toast.success(t("Copied {label}").replace("{label}", label)))
      .catch(() => toast.error(t("Copy failed")));
  };

  const builtinPreset = findBuiltinAppearance(botConfig.appearanceId);
  const activePack = builtinPreset
    ? undefined
    : appearancePacks.find((p) => p.id === botConfig.appearanceId);
  const isSpritePet = activePack?.kind === "sprite";
  const usesPetSize = builtinPreset ? builtinPreset.sizeKind === "pet" : isSpritePet;
  const paletteOptions = resolvePaletteOptions(builtinPreset);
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
      title: t("Runtime <codev-bot> protocol declaration"),
      value: botConfig.runtimeProtocolNote,
      onChange: (runtimeProtocolNote) => updateBotConfig({ runtimeProtocolNote }),
    },
    {
      key: "chief",
      title: t("Chief SOUL.md template"),
      path: "<appData>/bots/chief/SOUL.md",
      value: botConfig.chiefSoulTemplate,
      onChange: (chiefSoulTemplate) => updateBotConfig({ chiefSoulTemplate }),
    },
    {
      key: "project",
      title: t("Project Bot SOUL.md template"),
      path: "<workspace>/.agents/.codev/bot/SOUL.md",
      value: botConfig.projectSoulTemplate,
      onChange: (projectSoulTemplate) => updateBotConfig({ projectSoulTemplate }),
    },
    {
      key: "projectInit",
      title: t("Project Bot initial setup prompt"),
      value: botConfig.projectInitPrompt,
      onChange: (projectInitPrompt) => updateBotConfig({ projectInitPrompt }),
    },
    {
      key: "projectDistill",
      title: t("Project Bot daily / 06:00 self-distill prompt"),
      value: botConfig.projectDistillPrompt,
      onChange: (projectDistillPrompt) => updateBotConfig({ projectDistillPrompt }),
    },
    {
      key: "chiefReflect",
      title: t("Chief cross-project harvest prompt"),
      value: botConfig.chiefReflectPrompt,
      onChange: (chiefReflectPrompt) => updateBotConfig({ chiefReflectPrompt }),
    },
    {
      key: "heartbeat",
      title: t("Heartbeat self-check default prompt"),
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
          title={t("Enable Bot Steward")}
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

        <SettingRow title={t("Bot Avatar")}>
          <div className="flex flex-wrap items-center gap-1.5">
            {BUILTIN_APPEARANCES.map((preset) => {
              const active = botConfig.appearanceId === preset.id;
              return (
                <div
                  key={preset.id}
                  role="button"
                  tabIndex={0}
                  title={preset.description}
                  onClick={() => selectAppearance(preset.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      selectAppearance(preset.id);
                    }
                  }}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border py-1 pr-2.5 pl-1.5 text-[11px] transition-colors select-none ${
                    active
                      ? "border-primary/60 bg-accent text-foreground font-medium"
                      : "border-border/70 bg-background/40 text-muted-foreground hover:border-border hover:text-foreground"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="pointer-events-none flex size-5 shrink-0 items-center justify-center overflow-visible"
                  >
                    <span className="inline-flex scale-[0.54] items-center justify-center">
                      <BotOrb
                        mode="preview"
                        mood="idle"
                        needsYouCount={0}
                        orbSize={30}
                        petSize={38}
                        idleOpacity={1}
                        appearanceId={preset.id}
                        spritePalette={botConfig.spritePalette}
                        onOpen={() => {}}
                      />
                    </span>
                  </span>
                  <span>{preset.label}</span>
                </div>
              );
            })}
            {appearancePacks
              .filter(
                (pack) =>
                  !(
                    pack.source === "codex" &&
                    pack.displayName.trim() === "刀哥" &&
                    botConfig.appearanceId !== pack.id
                  ),
              )
              .map((pack) => {
                const active = botConfig.appearanceId === pack.id;
                return (
                  <span
                    key={pack.id}
                    className={`inline-flex items-center gap-1.5 rounded-md border py-1 pr-2 pl-1.5 text-[11px] transition-colors ${
                      active
                        ? "border-primary/60 bg-accent text-foreground font-medium"
                        : "border-border/70 bg-background/40 text-muted-foreground hover:border-border hover:text-foreground"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectAppearance(pack.id)}
                      title={pack.description ?? pack.assetPath}
                      className="inline-flex items-center gap-1.5"
                    >
                      <span
                        aria-hidden="true"
                        className="pointer-events-none flex size-5 shrink-0 items-center justify-center overflow-visible"
                      >
                        <span className="inline-flex scale-[0.54] items-center justify-center">
                          <BotOrb
                            mode="preview"
                            mood="idle"
                            needsYouCount={0}
                            orbSize={32}
                            petSize={38}
                            idleOpacity={1}
                            appearanceId={pack.id}
                            activePack={pack}
                            onOpen={() => {}}
                          />
                        </span>
                      </span>
                      <span className="max-w-28 truncate">{pack.displayName}</span>
                    </button>
                    <span className="rounded bg-muted px-1 text-[10px] leading-3.5 text-muted-foreground">
                      {pack.source === "codex"
                        ? "Codex"
                        : pack.kind === "widget"
                          ? t("Code skin")
                          : pack.kind === "sprite"
                            ? t("Pet")
                            : t("Image")}
                    </span>
                    {pack.source === "managed" && (
                      <button
                        type="button"
                        aria-label={t("Remove {name}").replace(
                          "{name}",
                          pack.displayName,
                        )}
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
          {paletteOptions.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">
                {t("Color theme:")}
              </span>
              {paletteOptions.map((p) => {
                const active =
                  (botConfig.spritePalette ?? DEFAULT_SPRITE_PALETTE) === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => updateBotConfig({ spritePalette: p.id })}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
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
        title={t("Custom Bot Appearance")}
        summary={`${activeEntrySize}px · ${t("Idle")} ${Math.round(botConfig.idleOpacity * 100)}%${botConfig.orbVisible ? "" : ` · ${t("Float hidden")}`}`}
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
              label: t(label),
            }))}
          />
        </div>

        {isTauri() && (
          <SettingRow
            title={t("Import custom appearance")}
            control={
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void handleUploadImage()}
                >
                  {t("Upload image…")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void handleImportPetDir()}
                >
                  {t("Import pet pack…")}
                </Button>
              </div>
            }
          />
        )}

        <SettingRow
          htmlFor="bot-size-range"
          title={t("Pet size")}
          control={
            <SettingSlider
              id="bot-size-range"
              min={usesPetSize ? 25 : 26}
              max={usesPetSize ? 100 : 44}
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
          title={t("Pet idle opacity")}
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
          title={t("Always on top")}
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
          title={t("Auto-detect local ~/.codex/pets")}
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
        title={t("Auto context handoff (Handoff)")}
        summary={
          botConfig.autoHandoff
            ? t("Enabled · {pct}%").replace(
                "{pct}",
                String(botConfig.handoffThresholdPercent),
              )
            : t("Disabled")
        }
      >
        <SettingRow
          htmlFor="bot-auto-handoff-switch"
          title={t("Auto-handoff to a new chat at threshold")}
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
          title={t("Auto-handoff trigger threshold")}
          info={t("Recommended: 70%")}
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
        title={t("Prompts & protocol declarations")}
        headerActions={(open) =>
          open ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                resetBotPrompts();
                toast.success(t("Default prompts and protocol restored"));
              }}
            >
              {t("Reset to defaults")}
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
                      {t("Copy content")}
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
