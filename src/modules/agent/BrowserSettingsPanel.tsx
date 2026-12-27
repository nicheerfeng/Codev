import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import { SettingCard, SettingRow } from "@/shared/ui-primitives";
import { useState } from "react";
import { useAgentStore } from "./store";

/** 嵌入式「启用浏览器协作」设置行，使用说明收进轻量弹窗。 */
export function BrowserSettingsRow() {
  const t = useT();
  const enabled = useAgentStore((s) => s.browserEnabled);
  const setEnabled = useAgentStore((s) => s.setBrowserEnabled);
  const [guideOpen, setGuideOpen] = useState(false);

  return (
    <>
      <SettingRow
        htmlFor="agent-browser-switch"
        title={t("Enable browser collaboration")}
        control={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setGuideOpen(true)}
            >
              {t("Guide")}
            </Button>
            <Switch
              id="agent-browser-switch"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
        }
      />

      <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
        <DialogContent draggable className="codev-settings-surface sm:max-w-md">
          <DialogTitle
            data-dialog-drag-handle=""
            className="cursor-grab text-[13px] font-semibold select-none active:cursor-grabbing"
          >
            {t("Browser collaboration guide")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("Entry points and usage for built-in browser collaboration")}
          </DialogDescription>
          <ol className="list-decimal space-y-2 pl-4 text-[11.5px] leading-relaxed text-muted-foreground">
            <li>
              {t(
                'Click 🌐 in the composer or "Hand to Agent" on the web toolbar to share the current page',
              )}
            </li>
            <li>
              {t(
                'Click "Point to Agent" to pick page elements and attach them to your draft',
              )}
            </li>
            <li>
              {t(
                'Click "Take over" for login or manual steps, then "Resume" when done',
              )}
            </li>
            <li>
              {t(
                'Click "End" to revoke access while keeping the page open; turning this off does not affect active sessions',
              )}
            </li>
          </ol>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function BrowserSettingsPanel() {
  return (
    <SettingCard>
      <BrowserSettingsRow />
    </SettingCard>
  );
}
