"use client";

import { useMemo } from "react";

import { useLanguage } from "@/hooks/use-language";

/**
 * Copy for the ACP conversation surface. Primary UI speaks in user terms
 * ("对话" / "Chat"); the protocol name only appears in secondary text.
 * Each entry is [zh-CN, zh-TW, en].
 */
const table = {
  modeLabel: ["交互方式", "互動方式", "Interface"],
  modeTerminal: ["终端", "終端", "Terminal"],
  modeTerminalHint: ["原生 TUI，功能最完整", "原生 TUI，功能最完整", "Native TUI, every feature"],
  modeChat: ["对话", "對話", "Chat"],
  modeChatHint: ["结构化消息、审批卡片与改动预览", "結構化訊息、審批卡片與變更預覽", "Structured messages, approval cards, diffs"],
  chatUnsupported: ["{cli} 暂不支持对话模式", "{cli} 暫不支援對話模式", "{cli} has no chat mode yet"],
  chatNeedsBridge: ["{cli} 的对话模式需要先装一个小组件，在终端运行下面的命令，装好后重新打开此窗口：", "{cli} 的對話模式需要先裝一個小元件，在終端執行下面的指令，裝好後重新開啟此視窗：", "Chat mode for {cli} needs a small add-on. Run this in a terminal, then reopen this dialog:"],
  chatNotInstalled: ["未检测到 {command}", "未偵測到 {command}", "{command} not found"],
  chatBadgeHint: ["对话模式：以聊天方式使用 CLI，在页面里审批操作、查看改动", "對話模式：以聊天方式使用 CLI，在頁面裡審批操作、查看變更", "Chat mode: use the CLI as a chat, approve actions and review changes in the page"],
  firstPromptLabel: ["第一条指令", "第一則指令", "First message"],
  optional: ["可选", "可選", "optional"],
  firstPromptPlaceholder: ["例如：阅读项目结构，列出可以改进的地方", "例如：閱讀專案結構，列出可以改進的地方", "e.g. Read the project and list what could be improved"],
  startChat: ["开始对话", "開始對話", "Start chat"],
  starting: ["正在启动…", "正在啟動…", "Starting…"],
  copy: ["复制", "複製", "Copy"],
  copied: ["已复制", "已複製", "Copied"],

  statusInitializing: ["连接中", "連線中", "Connecting"],
  statusIdle: ["就绪", "就緒", "Ready"],
  statusRunning: ["工作中", "工作中", "Working"],
  statusAwaiting: ["等你确认", "等你確認", "Needs you"],
  statusStopped: ["已停止", "已停止", "Stopped"],
  statusError: ["出错了", "發生錯誤", "Error"],

  back: ["会话", "會話", "Sessions"],
  connectingTitle: ["正在连接 {agent}", "正在連線 {agent}", "Connecting to {agent}"],
  connectingHint: ["启动进程并完成握手，通常只需几秒。你可以先输入第一条指令。", "啟動程序並完成交握，通常只需幾秒。你可以先輸入第一則指令。", "Starting the agent and handshaking — usually a few seconds. You can type your first message meanwhile."],
  emptyTitle: ["想让 {agent} 做什么？", "想讓 {agent} 做什麼？", "What should {agent} work on?"],
  emptyHint: ["描述目标即可。它会读代码、改文件、跑命令；涉及风险操作时会先征求你的同意。", "描述目標即可。它會讀程式碼、改檔案、執行指令；涉及風險操作時會先徵求你的同意。", "Describe the goal. It reads code, edits files and runs commands, and asks before anything risky."],
  suggestion1: ["梳理这个项目的结构和关键模块", "梳理這個專案的結構和關鍵模組", "Walk me through this project's structure"],
  suggestion2: ["检查未提交的改动，找出潜在问题", "檢查未提交的變更，找出潛在問題", "Review uncommitted changes for bugs"],
  suggestion3: ["为最近改动的模块补充测试", "為最近變更的模組補充測試", "Add tests for recently changed code"],

  composerPlaceholder: ["给 {agent} 发消息…", "傳訊息給 {agent}…", "Message {agent}…"],
  composerBusy: ["继续输入，本轮结束后自动发送", "繼續輸入，本輪結束後自動傳送", "Keep typing — sends when this turn ends"],
  composerStopped: ["会话已停止，输入 /resume 恢复", "會話已停止，輸入 /resume 恢復", "Session stopped — type /resume to continue"],
  composerError: ["会话未连接", "會話未連線", "Session not connected"],
  send: ["发送", "傳送", "Send"],
  queue: ["排队", "排隊", "Queue"],
  stop: ["停止", "停止", "Stop"],
  stopHint: ["停止本轮（排队的消息会一并清空）", "停止本輪（排隊的訊息會一併清空）", "Stop this turn (clears queued messages)"],
  shortcutHint: ["Enter 发送 · Shift+Enter 换行 · / 命令 · 可直接粘贴图片", "Enter 傳送 · Shift+Enter 換行 · / 指令 · 可直接貼上圖片", "Enter to send · Shift+Enter newline · / commands · paste images"],
  queuedLabel: ["排队中", "排隊中", "Queued"],
  queuedImages: ["{count} 张图片", "{count} 張圖片", "{count} images"],
  attachedImages: ["已附加的图片", "已附加的圖片", "Attached images"],
  attachedImageAlt: ["已附加的图片 {index}", "已附加的圖片 {index}", "Attached image {index}"],
  removeImage: ["移除图片", "移除圖片", "Remove image"],
  imagesUnsupported: ["{agent} 不支持图片输入", "{agent} 不支援圖片輸入", "{agent} can't take images"],
  imagesLimit: ["一次最多 {count} 张图片", "一次最多 {count} 張圖片", "At most {count} images per message"],
  imageTooLarge: ["单张图片需小于 2 MB", "單張圖片需小於 2 MB", "Each image must be under 2 MB"],
  imageBadType: ["只支持 PNG、JPEG、WebP、GIF", "只支援 PNG、JPEG、WebP、GIF", "PNG, JPEG, WebP or GIF only"],
  removeQueued: ["移除", "移除", "Remove"],
  commandsTitle: ["命令", "指令", "Commands"],
  hostCommandsTitle: ["会话操作", "會話操作", "Session actions"],
  cmdStopTurn: ["停止本轮（排队消息一并清空）", "停止本輪（排隊訊息一併清空）", "Stop this turn (clears queued messages)"],
  cmdStopSession: ["关闭对话，结束 CLI 进程", "關閉對話，結束 CLI 程序", "Close this chat and end the CLI process"],
  cmdResume: ["恢复会话，接着之前的上下文", "恢復會話，接續先前的上下文", "Resume with the saved context"],
  cmdNewChat: ["在同一项目新建对话", "在同一專案新建對話", "Start a new chat in this project"],
  cmdOpenTerminal: ["打开同 CLI 的终端会话", "開啟同 CLI 的終端會話", "Open a terminal session for this CLI"],
  modeSelect: ["模式", "模式", "Mode"],
  modelSelect: ["模型", "模型", "Model"],

  permissionTitle: ["{agent} 想要执行一项操作", "{agent} 想要執行一項操作", "{agent} wants to run an action"],
  permissionHint: ["数字键快速选择 · Esc 拒绝", "數字鍵快速選擇 · Esc 拒絕", "Number keys to choose · Esc to reject"],
  optAllowOnce: ["允许本次", "允許本次", "Allow once"],
  optAllowAlways: ["始终允许", "一律允許", "Always allow"],
  optRejectOnce: ["拒绝", "拒絕", "Reject"],
  optRejectAlways: ["始终拒绝", "一律拒絕", "Always reject"],
  permApproved: ["已允许", "已允許", "Allowed"],
  permRejected: ["已拒绝", "已拒絕", "Rejected"],
  permCancelled: ["已取消", "已取消", "Cancelled"],
  permExpired: ["已失效", "已失效", "Expired"],

  thinking: ["思考中", "思考中", "Thinking"],
  thought: ["思考过程", "思考過程", "Thoughts"],
  kindRead: ["读取", "讀取", "Read"],
  kindEdit: ["编辑", "編輯", "Edit"],
  kindDelete: ["删除", "刪除", "Delete"],
  kindMove: ["移动", "移動", "Move"],
  kindSearch: ["搜索", "搜尋", "Search"],
  kindExecute: ["执行", "執行", "Run"],
  kindThink: ["推理", "推理", "Think"],
  kindFetch: ["获取", "擷取", "Fetch"],
  kindSwitchMode: ["切换模式", "切換模式", "Switch mode"],
  kindOther: ["工具", "工具", "Tool"],
  toolInput: ["参数", "參數", "Input"],
  toolOutput: ["输出", "輸出", "Output"],
  toolTerminal: ["终端输出由 Agent 管理", "終端輸出由 Agent 管理", "Terminal output is managed by the agent"],
  diffTruncated: ["内容过长，已截断", "內容過長，已截斷", "Content truncated"],
  newFile: ["新文件", "新檔案", "New file"],
  showMore: ["展开全部 {count} 项", "展開全部 {count} 項", "Show all {count}"],
  showLess: ["收起", "收合", "Show less"],

  turnDone: ["完成", "完成", "Done"],
  turnCancelled: ["已停止", "已停止", "Stopped"],
  turnError: ["出错", "出錯", "Failed"],
  turnMaxTokens: ["达到输出上限", "達到輸出上限", "Hit the output limit"],
  turnMaxRequests: ["达到单轮请求上限", "達到單輪請求上限", "Hit the request limit"],
  turnRefusal: ["Agent 拒绝了此请求", "Agent 拒絕了此請求", "The agent refused"],
  turnInterrupted: ["会话中断", "會話中斷", "Interrupted"],
  workingFor: ["已工作 {duration}", "已工作 {duration}", "Working for {duration}"],
  actionsCount: ["{count} 个操作", "{count} 個操作", "{count} actions"],
  filesCount: ["{count} 个文件", "{count} 個檔案", "{count} files"],
  plan: ["计划", "計畫", "Plan"],

  noticeResumed: ["已恢复，沿用之前的上下文", "已恢復，沿用先前的上下文", "Resumed with the previous context"],
  noticeContextReset: ["该 CLI 不支持恢复历史，已用新的上下文继续", "該 CLI 不支援恢復歷史，已用新的上下文繼續", "This CLI can't reload history; continuing with a fresh context"],

  errAuthTitle: ["{agent} 需要登录", "{agent} 需要登入", "{agent} needs you to sign in"],
  errAuthHint: ["在终端里完成登录，然后点“重新连接”。", "在終端完成登入後，點「重新連線」。", "Sign in from a terminal, then reconnect."],
  errSpawnTitle: ["无法启动 {agent}", "無法啟動 {agent}", "Couldn't start {agent}"],
  errInitTitle: ["连接 {agent} 失败", "連線 {agent} 失敗", "Couldn't connect to {agent}"],
  errExitTitle: ["{agent} 意外退出", "{agent} 意外結束", "{agent} exited unexpectedly"],
  errDetails: ["错误详情", "錯誤詳情", "Details"],
  reconnect: ["重新连接", "重新連線", "Reconnect"],
  openTerminal: ["打开终端会话", "開啟終端會話", "Open a terminal session"],
  stoppedTitle: ["会话已停止", "會話已停止", "Session stopped"],
  stoppedHintResume: ["历史已保存。恢复后 {agent} 会接着之前的上下文继续。", "歷史已保存。恢復後 {agent} 會接續先前的上下文。", "History is saved. Resume and {agent} picks up where it left off."],
  stoppedHintFresh: ["历史已保存。{agent} 不支持恢复上下文，恢复后将以新的上下文继续。", "歷史已保存。{agent} 不支援恢復上下文，恢復後將以新的上下文繼續。", "History is saved. {agent} can't reload context, so it resumes fresh."],
  resume: ["恢复会话", "恢復會話", "Resume"],

  menuStop: ["停止会话", "停止會話", "Stop session"],
  menuDelete: ["删除会话", "刪除會話", "Delete session"],
  menuCopyPath: ["复制工作目录", "複製工作目錄", "Copy working directory"],
  deleteTitle: ["删除这个对话？", "刪除這個對話？", "Delete this conversation?"],
  deleteBody: ["对话记录会被永久删除，工作区里的文件改动不受影响。", "對話紀錄會被永久刪除，工作區的檔案變更不受影響。", "The transcript is deleted for good. Files in the workspace are untouched."],
  cancel: ["取消", "取消", "Cancel"],
  delete: ["删除", "刪除", "Delete"],
  togglePanel: ["改动与详情", "變更與詳情", "Changes & details"],
  jumpLatest: ["回到最新", "回到最新", "Jump to latest"],

  usageLabel: ["上下文用量", "上下文用量", "Context usage"],
  usageChipLabel: [
    "上下文用量 {percent}%（{used} / {size}）",
    "上下文用量 {percent}%（{used} / {size}）",
    "Context usage {percent}% ({used} / {size})",
  ],
  usageCost: ["花费", "花費", "Cost"],
  usageTurns: ["轮次", "輪次", "Turns"],
  changesEmpty: ["没有未提交的改动", "沒有未提交的變更", "No uncommitted changes"],
  notGit: ["工作目录不是 Git 仓库", "工作目錄不是 Git 儲存庫", "Not a Git repository"],
  touchedFiles: ["本次对话改过的文件", "本次對話改過的檔案", "Edited in this conversation"],
  workingTree: ["工作区", "工作區", "Working tree"],
  refreshList: ["刷新", "重新整理", "Refresh"],

  boardBadge: ["对话", "對話", "Chat"],
  boardAwaiting: ["待确认 {count}", "待確認 {count}", "{count} to review"],
  createFailed: ["启动对话失败", "啟動對話失敗", "Couldn't start the chat"],
  actionFailed: ["操作失败", "操作失敗", "Action failed"],
} as const;

export type AcpCopyKey = keyof typeof table;
export type AcpCopy = Record<AcpCopyKey, string> & {
  fmt: (key: AcpCopyKey, vars: Record<string, string | number>) => string;
};

export function buildAcpCopy(language: string): AcpCopy {
  const index = language === "en" ? 2 : language === "zh-TW" ? 1 : 0;
  const out = {} as Record<AcpCopyKey, string>;
  for (const key of Object.keys(table) as AcpCopyKey[]) {
    out[key] = table[key][index];
  }
  return Object.assign(out, {
    fmt: (key: AcpCopyKey, vars: Record<string, string | number>) =>
      Object.entries(vars).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), out[key]),
  });
}

export function useAcpCopy(): AcpCopy {
  const { language } = useLanguage();
  return useMemo(() => buildAcpCopy(language), [language]);
}
