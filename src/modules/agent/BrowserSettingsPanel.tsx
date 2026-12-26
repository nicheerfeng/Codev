import { Switch } from "@/components/ui/switch";
import { SettingGroup, SettingRow } from "@/shared/ui-primitives";
import { useAgentStore } from "./store";

export function BrowserSettingsPanel() {
  const enabled = useAgentStore((s) => s.browserEnabled);
  const setEnabled = useAgentStore((s) => s.setBrowserEnabled);

  return (
    <>
      <SettingGroup title="浏览器协作">
        <SettingRow
          htmlFor="agent-browser-switch"
          title="启用浏览器协作"
          hint="开启后只在消息区显示入口，不会自动授权任何页面"
          control={
            <Switch
              id="agent-browser-switch"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          }
        />
      </SettingGroup>
      <SettingGroup title="使用方法" collapsible>
        <ol className="list-decimal space-y-2 py-2 pl-5 text-[12px] leading-relaxed text-muted-foreground">
          <li>点击输入框 🌐 或网页工具栏「交给 Agent」指定页面</li>
          <li>点击「指给 Agent」选择页面元素，加入消息草稿</li>
          <li>需登录或手动操作时点「我来操作」，完成后点「继续任务」</li>
          <li>点「结束」撤销授权并保留网页；关闭开关不影响已接入会话</li>
        </ol>
      </SettingGroup>
    </>
  );
}
