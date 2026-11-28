import { useLanguage } from "@/hooks/use-language";

const zh = {
  paletteLabel: "斜杠命令",
  noMatch: "无匹配命令，Enter 将原样发送。",
  categories: {
    session: "对话",
    model: "模型",
    info: "信息",
  } as Record<string, string>,
  // Localized descriptions keyed by the server command name; unknown names
  // fall back to the server-provided English description.
  descriptions: {
    help: "查看可用命令与用法",
    model: "查看或切换当前模型",
    status: "查看当前对话与运行状态",
    stop: "停止当前运行的任务",
    new: "开始新对话",
    playbook: "查看或使用指定 Playbook",
    usage: "查看 token 与时间消耗",
    skills: "列出可用的 Skill",
    playbooks: "列出可用的 Playbook",
  } as Record<string, string>,
};

const en: typeof zh = {
  paletteLabel: "Slash commands",
  noMatch: "No matching commands; Enter sends the text as-is.",
  categories: {
    session: "Conversation",
    model: "Model",
    info: "Info",
  },
  descriptions: {
    help: "Show available commands and usage",
    model: "Show or switch the active model",
    status: "Show the current conversation and run status",
    stop: "Stop the currently running task",
    new: "Start a new conversation",
    playbook: "Show or run a playbook by name",
    usage: "Show token and time usage",
    skills: "List available skills",
    playbooks: "List available playbooks",
  },
};

const zhTW: typeof zh = {
  paletteLabel: "斜槓命令",
  noMatch: "無匹配命令，Enter 將原樣傳送。",
  categories: {
    session: "對話",
    model: "模型",
    info: "資訊",
  },
  descriptions: {
    help: "檢視可用命令與用法",
    model: "檢視或切換目前模型",
    status: "檢視目前對話與執行狀態",
    stop: "停止目前執行的任務",
    new: "開始新對話",
    playbook: "檢視或使用指定 Playbook",
    usage: "檢視 token 與時間消耗",
    skills: "列出可用的 Skill",
    playbooks: "列出可用的 Playbook",
  },
};

export function useCopilotCommandsCopy() {
  const { language } = useLanguage();
  return language === "en" ? en : language === "zh-TW" ? zhTW : zh;
}
