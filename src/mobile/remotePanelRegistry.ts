import AiChat02Icon from "@hugeicons/core-free-icons/AiChat02Icon";
import BotIcon from "@hugeicons/core-free-icons/BotIcon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import Notification01Icon from "@hugeicons/core-free-icons/Notification01Icon";
import ComputerTerminal02Icon from "@hugeicons/core-free-icons/ComputerTerminal02Icon";
import CheckListIcon from "@hugeicons/core-free-icons/CheckListIcon";

export const REMOTE_PANELS = [
  { id: "agent", label: "Agent", icon: AiChat02Icon },
  { id: "bot", label: "Bot", icon: BotIcon },
  { id: "files", label: "文件", icon: Folder01Icon },
  { id: "forge", label: "Git 收件箱", icon: Notification01Icon },
  { id: "terminal", label: "终端", icon: ComputerTerminal02Icon },
  { id: "notepad", label: "记事本", icon: CheckListIcon },
] as const;

export type RemotePanelId = (typeof REMOTE_PANELS)[number]["id"];
