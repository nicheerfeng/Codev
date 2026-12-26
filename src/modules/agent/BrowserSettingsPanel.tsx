import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { SettingCard, SettingRow } from "@/shared/ui-primitives";
import { useState } from "react";
import { useAgentStore } from "./store";

/** 嵌入式「启用浏览器协作」设置行，使用说明收进轻量弹窗。 */
export function BrowserSettingsRow() {
  const enabled = useAgentStore((s) => s.browserEnabled);
  const setEnabled = useAgentStore((s) => s.setBrowserEnabled);
  const [guideOpen, setGuideOpen] = useState(false);

  return (
    <>
      <SettingRow
        htmlFor="agent-browser-switch"
        title="启用浏览器协作"
        control={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setGuideOpen(true)}
            >
              说明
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
        <DialogContent draggable className="sm:max-w-md">
          <DialogTitle
            data-dialog-drag-handle=""
            className="cursor-grab text-[13px] font-semibold select-none active:cursor-grabbing"
          >
            浏览器协作说明
          </DialogTitle>
          <DialogDescription className="sr-only">
            内嵌浏览器协作入口与使用方式
          </DialogDescription>
          <ol className="list-decimal space-y-2 pl-4 text-[11.5px] leading-relaxed text-muted-foreground">
            <li>点击输入框 🌐 或网页工具栏「交给 Agent」指定当前页面</li>
            <li>点击「指给 Agent」点选页面元素，自动加入消息草稿</li>
            <li>需登录或手动操作时点「我来操作」，完成后点「继续任务」</li>
            <li>点「结束」撤销授权并保留网页；关闭开关不影响已接入会话</li>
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
