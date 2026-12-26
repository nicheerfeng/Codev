import { Switch } from "@/components/ui/switch";
import {
  SettingCard,
  SettingRow,
  SettingSectionHeader,
} from "@/shared/ui-primitives";
import { useAgentStore } from "./store";

export function BrowserSettingsPanel() {
  const enabled = useAgentStore((s) => s.browserEnabled);
  const setEnabled = useAgentStore((s) => s.setBrowserEnabled);

  return (
    <section id="agent-general-browser" className="space-y-2.5">
      <SettingSectionHeader title="浏览器协作" />
      <SettingCard>
        <SettingRow
          htmlFor="agent-browser-switch"
          title="启用浏览器协作"
          info="显示浏览器协作入口，开启不自动授权"
          control={
            <Switch
              id="agent-browser-switch"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          }
        />
        <div className="px-3.5 py-2.5">
          <ol className="list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-muted-foreground/80">
            <li>点击输入框 🌐 或网页工具栏「交给 Agent」指定页面</li>
            <li>点击「指给 Agent」选择页面元素，加入消息草稿</li>
            <li>需登录或手动操作时点「我来操作」，完成后点「继续任务」</li>
            <li>点「结束」撤销授权并保留网页；关闭开关不影响已接入会话</li>
          </ol>
        </div>
      </SettingCard>
    </section>
  );
}
