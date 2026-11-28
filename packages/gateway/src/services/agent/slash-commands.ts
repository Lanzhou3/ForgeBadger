/**
 * Copilot slash commands — a registry of local replies answered straight from
 * platform state. A command short-circuits the regular conversation flow
 * before any history projection or model call; the orchestrator persists the
 * reply as an ordinary assistant turn so clients render it exactly like a
 * normal answer.
 */
import type { Database } from "../../db/types.js";
import { CopilotPreferencesRepository } from "../../db/repositories/copilot-preferences-repository.js";
import { ModelProviderRepository } from "../../db/repositories/model-provider-repository.js";
import { CopilotFollowups } from "./followups.js";
import type { CopilotPlaybookSummary } from "./skills/skill-queries.js";
import { listCopilotPlaybooks } from "./skills/skill-queries.js";

export type SlashCommandCategory = "session" | "model" | "info";

export interface SlashCommandContext {
  db: Database;
  masterKey: string;
  userId: string;
  conversationId: string;
  runId: string;
  projectId?: string | undefined;
  /** Raw text after "/name ". */
  args: string;
  /** Lazy playbook summaries, byte-identical to the list_playbooks tool. */
  listPlaybooks: () => readonly CopilotPlaybookSummary[];
}

export interface SlashCommand {
  /** Command name without the leading slash. */
  name: string;
  usage: string;
  description: string;
  category: SlashCommandCategory;
  handler(context: SlashCommandContext): string | Promise<string>;
}

function currentModelLabel(context: SlashCommandContext): string {
  const preferences = new CopilotPreferencesRepository(context.db, context.userId, context.masterKey).get();
  if (!preferences.modelId) return "默认（跟随运行选项）";
  const profile = new ModelProviderRepository(context.db, context.userId, context.masterKey)
    .listModelProfiles().find(model => model.id === preferences.modelId);
  return profile ? `${profile.name}（${profile.providerName}，id: ${profile.id}）` : preferences.modelId;
}

function listModelCatalog(context: SlashCommandContext): string[] {
  const repository = new ModelProviderRepository(context.db, context.userId, context.masterKey);
  const preferences = new CopilotPreferencesRepository(context.db, context.userId, context.masterKey).get();
  const lines: string[] = [];
  for (const provider of repository.listProviderProfiles()) {
    for (const model of repository.listModelProfiles(provider.id)) {
      const marker = model.id === preferences.modelId ? "（当前）" : "";
      lines.push(`- ${model.id}: ${model.name} @ ${provider.name}${marker}`);
    }
  }
  return lines;
}

function switchModel(context: SlashCommandContext, query: string): string {
  const repository = new ModelProviderRepository(context.db, context.userId, context.masterKey);
  const models = repository.listModelProfiles();
  const match = models.find(model => model.id === query)
    ?? models.find(model => model.name.toLowerCase() === query.toLowerCase());
  if (!match) return `没有找到模型 "${query}"。用 /model list 查看可用模型。`;
  new CopilotPreferencesRepository(context.db, context.userId, context.masterKey).set({ modelId: match.id });
  return `已切换模型到 ${match.name}（${match.providerName}，id: ${match.id}）。该偏好对该账号所有新会话生效；显式指定模型的运行不受影响。`;
}

function playbooksListing(context: SlashCommandContext): string {
  const summaries = context.listPlaybooks();
  return [
    `Available Copilot playbooks (${summaries.length}):`,
    ...summaries.map((skill) => `- ${skill.name}: ${skill.description}`)
  ].join("\n");
}

function playbookContent(context: SlashCommandContext): string {
  const name = context.args.trim();
  if (!name) return "用法：/playbook <name>。把指定 playbook 全文载入对话，后续 run 的模型即可看到。";
  const playbooks = listCopilotPlaybooks(context.db, context.userId, {});
  const match = playbooks.find(playbook => playbook.name.toLowerCase() === name.toLowerCase());
  if (!match) {
    const available = playbooks.map(playbook => playbook.name).join(", ") || "(无可用 playbook)";
    return `没有找到 playbook "${name}"。可用：${available}`;
  }
  return `Playbook「${match.name}」全文：\n${match.content.slice(0, 20_000)}`;
}

function statusReport(context: SlashCommandContext): string {
  const activeRun = context.db.prepare(`SELECT status,steps FROM copilot_runs WHERE user_id=? AND conversation_id=? AND status IN ('pending','running','awaiting_approval') ORDER BY created_at DESC LIMIT 1`)
    .get(context.userId, context.conversationId) as { status: string; steps: number } | undefined;
  return [
    `活跃 run：${activeRun ? `${activeRun.status}（${activeRun.steps} 步）` : "无"}（本条 /status 即其命令回合）`,
    `当前模型：${currentModelLabel(context)}`
  ].join("\n");
}

function stopWork(context: SlashCommandContext): string {
  // Single-active-run invariant: the only active run is this command turn
  // itself, which must complete to deliver the reply — so /stop cancels what
  // can still be cancelled: queued follow-ups.
  const followups = new CopilotFollowups(context.db, context.userId).list(context.conversationId);
  let cancelled = 0;
  for (const item of followups) if (item.status === "queued" && new CopilotFollowups(context.db, context.userId).cancel(item.id)) cancelled += 1;
  const queuedLeft = followups.filter(item => item.status === "queued").length - cancelled;
  return `已取消 ${cancelled} 条排队 follow-up。当前对话没有其它活跃 run 可停止${queuedLeft > 0 ? "（仍有 follow-up 在排队）" : ""}。`;
}

export function createSlashCommands(): SlashCommand[] {
  return [
    { name: "help", usage: "/help", description: "按类别列出全部命令与用法", category: "info", handler: () => helpText() },
    { name: "model", usage: "/model [list|<id>]", description: "查看或切换模型（保存为服务端偏好）", category: "model", handler: (context) => {
      const args = context.args.trim();
      if (!args) return `当前模型：${currentModelLabel(context)}\n用 /model list 列出全部模型；/model <id> 切换（保存为服务端偏好）。`;
      if (args.toLowerCase() === "list") {
        const catalog = listModelCatalog(context);
        return ["可用模型：", ...(catalog.length ? catalog : ["（尚未配置模型，请先到模型页添加 provider）"])].join("\n");
      }
      return switchModel(context, args);
    } },
    { name: "status", usage: "/status", description: "当前对话状态：run、模型", category: "info", handler: statusReport },
    { name: "stop", usage: "/stop", description: "取消排队 follow-up 并停止当前工作", category: "session", handler: stopWork },
    { name: "new", usage: "/new", description: "如何开始一个新对话", category: "session", handler: () => "在 Web 控制台点击新建对话即可开始新会话（/copilot）。命令无法替你切换页面。" },
    { name: "playbook", usage: "/playbook <name>", description: "把指定 playbook 全文载入对话", category: "info", handler: playbookContent },
    { name: "playbooks", usage: "/playbooks", description: "列出可用 Copilot playbooks", category: "info", handler: playbooksListing },
    { name: "skills", usage: "/skills", description: "CLI Skill 管理入口提示", category: "info", handler: () => "CLI Skills are managed on the Skills page. Use /playbooks for Copilot operating guides." }
  ];
}

let registry: SlashCommand[] | undefined;
export function listSlashCommands(): SlashCommand[] {
  registry ??= createSlashCommands();
  return registry;
}

export function helpText(): string {
  const lines: string[] = ["可用命令："];
  for (const category of ["session", "model", "info"] as const) {
    lines.push(`[${category}]`);
    for (const command of listSlashCommands().filter(entry => entry.category === category))
      lines.push(`  ${command.usage} — ${command.description}`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Parsing and suggestions
// ---------------------------------------------------------------------------

export interface ParsedSlashInput { name: string; args: string }

export function parseSlashInput(userText: string): ParsedSlashInput | undefined {
  const trimmed = userText.trim();
  if (!trimmed.startsWith("/")) return undefined;
  const body = trimmed.slice(1);
  if (!body) return { name: "", args: "" };
  const space = body.search(/\s/u);
  const name = (space === -1 ? body : body.slice(0, space)).toLowerCase();
  const args = space === -1 ? "" : body.slice(space + 1).trim();
  return { name, args };
}

function levenshtein(a: string, b: string): number {
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0]!;
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const upper = previous[j]!;
      previous[j] = Math.min(upper + 1, previous[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = upper;
    }
  }
  return previous[b.length]!;
}

function isSubsequence(needle: string, haystack: string): boolean {
  let index = 0;
  for (const char of haystack) if (char === needle[index]) index += 1;
  return index === needle.length;
}

export function suggestCommands(name: string, limit = 3): string[] {
  if (!name) return [];
  const scored = listSlashCommands()
    .map(command => ({ command, distance: levenshtein(name, command.name) }))
    .filter(entry => entry.distance <= 2 || (name.length >= 3 && (isSubsequence(name, entry.command.name) || isSubsequence(entry.command.name, name))))
    .sort((a, b) => a.distance - b.distance);
  return scored.slice(0, limit).map(entry => `/${entry.command.name}`);
}

function unknownCommandReply(userText: string, parsed: ParsedSlashInput): string {
  const suggestions = suggestCommands(parsed.name);
  const lines = [`未知命令：${userText.trim()}`, "输入 /help 查看全部命令。"];
  if (suggestions.length) lines.push(`你是不是想用：${suggestions.join("、")}`);
  return lines.join("\n");
}

/**
 * Resolve a user turn that is a local command. Returns the formatted reply,
 * or null when the input must go through the regular model flow. Matching is
 * case-insensitive, tolerates surrounding whitespace, and passes everything
 * after the command name as args. `/` alone or an unknown command replies
 * with suggestions instead of hitting the model.
 */
export function resolveLocalCommandReply(
  userText: string,
  listPlaybooks: () => readonly CopilotPlaybookSummary[],
  context?: SlashCommandContext
): string | Promise<string> | null {
  const parsed = parseSlashInput(userText);
  if (!parsed) return null;
  const command = listSlashCommands().find(entry => entry.name === parsed.name);
  if (!command) return unknownCommandReply(userText, parsed);
  const runHandler = () => command.handler({ ...(context ?? EMPTY_CONTEXT), args: parsed.args, listPlaybooks });
  try {
    const result = runHandler();
    if (typeof result === "string") return result;
    return Promise.resolve(result).catch(error => `命令执行失败：${error instanceof Error ? error.message : "未知错误"}`);
  } catch (error) {
    // A broken command must not take down the run: answer with a local error reply.
    return `命令执行失败：${error instanceof Error ? error.message : "未知错误"}`;
  }
}

/** Context-free commands keep working for pure parsing callers. */
const EMPTY_CONTEXT: SlashCommandContext = {
  db: undefined as never, masterKey: "", userId: "", conversationId: "", runId: "",
  args: "", listPlaybooks: () => []
};
