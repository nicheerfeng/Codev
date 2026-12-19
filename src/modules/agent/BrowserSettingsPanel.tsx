import { Switch } from "@/components/ui/switch";
import { SettingCard, SettingRow, SettingSectionHeader } from "@/shared/ui-primitives";
import { useAgentStore } from "./store";

export function BrowserSettingsPanel() {
  const enabled = useAgentStore((s) => s.browserEnabled);
  const setEnabled = useAgentStore((s) => s.setBrowserEnabled);

  return (
    <section className="space-y-4">
      <SettingCard>
        <SettingRow
          htmlFor="agent-browser-switch"
          title="启用浏览器协作"
          description="在 Windows 桌面端的 Agent 输入框和网页工具栏显示浏览器协作按钮。开启后不会自动授权。"
          control={
            <Switch
              id="agent-browser-switch"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          }
        />
      </SettingCard>
      <SettingSectionHeader title="使用方法" />
      <ol className="list-decimal space-y-2 pl-5 text-xs leading-relaxed text-muted-foreground">
        <li>点击输入框下方的 🌐，输入任务并发送。也可以先打开网页，点击「交给 Agent」指定页面。</li>
        <li>点击网页工具栏的「指给 Agent」，再选择页面元素，即可把它添加到消息草稿。</li>
        <li>需要登录或手动操作时，点击「我来操作」，完成后点击「继续任务」。</li>
        <li>点击对话框中的「结束」撤销该会话的授权，网页会保留。关闭上方开关不会中断已接入的会话。</li>
      </ol>
    </section>
  );
}
