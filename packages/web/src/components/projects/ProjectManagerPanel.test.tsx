// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { LanguageProvider } from "@/hooks/use-language";
import { ProjectManagerPanel } from "./ProjectManagerPanel";

const {
  getProjectManagerGoalMock,
  updateProjectManagerGoalMock,
  deleteProjectManagerGoalMock,
  discoverAdaptersMock,
  listProjectManagerWorkItemsMock,
  listProjectManagerTaskPacketsMock,
  listProjectManagerStagesMock,
  listProjectManagerWorkItemLinksMock,
  listProjectManagerLedgerMock,
  getProjectManagerTaskPacketMock,
  listSessionsMock,
  startProjectManagerTaskPacketMock,
  createProjectManagerWorkItemMock,
  updateProjectManagerWorkItemMock,
  updateProjectManagerWorkItemStatusMock,
  listGoalsMock,
  getGoalMock,
  createProjectManagerStageMock,
  updateProjectManagerStageMock,
  reorderProjectManagerStagesMock,
  deleteProjectManagerStageMock,
  seedProjectManagerStageTemplateMock,
  addProjectManagerWorkItemDependencyMock,
  removeProjectManagerWorkItemDependencyMock,
  attachProjectManagerWorkItemEvidenceMock,
  listProjectManagerStarterPacksMock,
  createProjectManagerStarterPackTaskPacketMock,
} = vi.hoisted(() => ({
  getProjectManagerGoalMock: vi.fn(),
  updateProjectManagerGoalMock: vi.fn(),
  deleteProjectManagerGoalMock: vi.fn(),
  discoverAdaptersMock: vi.fn(),
  listProjectManagerWorkItemsMock: vi.fn(),
  listProjectManagerTaskPacketsMock: vi.fn(),
  listProjectManagerStagesMock: vi.fn(),
  listProjectManagerWorkItemLinksMock: vi.fn(),
  listProjectManagerLedgerMock: vi.fn(),
  getProjectManagerTaskPacketMock: vi.fn(),
  listSessionsMock: vi.fn(),
  startProjectManagerTaskPacketMock: vi.fn(),
  createProjectManagerWorkItemMock: vi.fn(),
  updateProjectManagerWorkItemMock: vi.fn(),
  updateProjectManagerWorkItemStatusMock: vi.fn(),
  listGoalsMock: vi.fn(),
  getGoalMock: vi.fn(),
  createProjectManagerStageMock: vi.fn(),
  updateProjectManagerStageMock: vi.fn(),
  reorderProjectManagerStagesMock: vi.fn(),
  deleteProjectManagerStageMock: vi.fn(),
  seedProjectManagerStageTemplateMock: vi.fn(),
  addProjectManagerWorkItemDependencyMock: vi.fn(),
  removeProjectManagerWorkItemDependencyMock: vi.fn(),
  attachProjectManagerWorkItemEvidenceMock: vi.fn(),
  listProjectManagerStarterPacksMock: vi.fn(),
  createProjectManagerStarterPackTaskPacketMock: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    getProjectManagerGoal: getProjectManagerGoalMock,
    updateProjectManagerGoal: updateProjectManagerGoalMock,
    deleteProjectManagerGoal: deleteProjectManagerGoalMock,
    discoverAdapters: discoverAdaptersMock,
    listProjectManagerWorkItems: listProjectManagerWorkItemsMock,
    listProjectManagerTaskPackets: listProjectManagerTaskPacketsMock,
    listProjectManagerStages: listProjectManagerStagesMock,
    listProjectManagerWorkItemLinks: listProjectManagerWorkItemLinksMock,
    listProjectManagerLedger: listProjectManagerLedgerMock,
    getProjectManagerTaskPacket: getProjectManagerTaskPacketMock,
    listSessions: listSessionsMock,
    startProjectManagerTaskPacket: startProjectManagerTaskPacketMock,
    createProjectManagerWorkItem: createProjectManagerWorkItemMock,
    updateProjectManagerWorkItem: updateProjectManagerWorkItemMock,
    updateProjectManagerWorkItemStatus: updateProjectManagerWorkItemStatusMock,
    createProjectManagerStage: createProjectManagerStageMock,
    updateProjectManagerStage: updateProjectManagerStageMock,
    reorderProjectManagerStages: reorderProjectManagerStagesMock,
    deleteProjectManagerStage: deleteProjectManagerStageMock,
    seedProjectManagerStageTemplate: seedProjectManagerStageTemplateMock,
    addProjectManagerWorkItemDependency: addProjectManagerWorkItemDependencyMock,
    removeProjectManagerWorkItemDependency: removeProjectManagerWorkItemDependencyMock,
    attachProjectManagerWorkItemEvidence: attachProjectManagerWorkItemEvidenceMock,
    listProjectManagerStarterPacks: listProjectManagerStarterPacksMock,
    createProjectManagerStarterPackTaskPacket: createProjectManagerStarterPackTaskPacketMock,
  };
});

vi.mock("@/lib/copilot-api", () => ({
  listGoals: listGoalsMock,
  getGoal: getGoalMock,
}));

vi.mock("@/components/workspaces/TaskExecutionPanel", () => ({
  TaskExecutionPanel: () => <div data-testid="task-execution-panel-stub" />,
}));

const stages = [
  {
    id: "stage-1",
    projectId: "project-1",
    name: "编码实现",
    description: null,
    position: 0,
    status: "active",
    createdAt: 1,
    updatedAt: 1,
  },
];

const workItems = [
  {
    id: "item-1",
    revision: 3,
    projectId: "project-1",
    title: "实现登录",
    description: null,
    status: "in_progress" as const,
    priority: 0,
    acceptanceCriteria: [],
    evidenceRefCount: 0,
    evidenceRefs: [],
    stageId: "stage-1",
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: "item-2",
    revision: 1,
    projectId: "project-1",
    title: "整理需求",
    description: null,
    status: "todo" as const,
    priority: 0,
    acceptanceCriteria: [],
    evidenceRefCount: 0,
    evidenceRefs: [],
    stageId: null,
    createdAt: 2,
    updatedAt: 2,
  },
  {
    id: "item-3",
    revision: 2,
    projectId: "project-1",
    title: "已完成基础脚手架",
    description: null,
    status: "done" as const,
    priority: 0,
    acceptanceCriteria: [],
    evidenceRefCount: 1,
    evidenceRefs: [{ kind: "test", ref: "scaffold.test.ts" }],
    stageId: null,
    createdAt: 0,
    updatedAt: 0,
  },
];

const links = [
  {
    id: "link-1",
    projectId: "project-1",
    blockerWorkItemId: "item-2",
    blockedWorkItemId: "item-1",
    createdAt: 3,
  },
];

const taskPackets = [
  {
    id: "item-1:task-packet",
    projectId: "project-1",
    workItemId: "item-1",
    workItemStatus: "in_progress" as const,
    queueStatus: "running" as const,
    title: "实现登录",
    updatedAt: 1,
    prompt: "Task: 实现登录",
    acceptanceCriteria: [],
    expectedVerification: [],
    evidenceRequirements: [],
    runtime: { adapter: "claude", templateId: null },
    sessionLink: {
      sessionId: "session-1",
      status: "running",
      aiTool: "claude",
      href: "/sessions/session-1",
    },
    blockedReason: null,
  },
  {
    id: "item-2:task-packet",
    projectId: "project-1",
    workItemId: "item-2",
    workItemStatus: "todo" as const,
    queueStatus: "planned" as const,
    title: "整理需求",
    updatedAt: 2,
    prompt: "Task: 整理需求",
    acceptanceCriteria: [],
    expectedVerification: [],
    evidenceRequirements: [],
    runtime: { adapter: "claude", templateId: null },
    sessionLink: null,
    blockedReason: "no_linked_session",
  },
];

const adapters = [
  {
    id: "claude",
    label: "Claude Code",
    command: "claude",
    supportLevel: "supported",
    launchEnabled: true,
    configDir: ".claude",
    runtimeModes: ["terminal"],
    available: true,
    status: "available",
    version: "1.2.0",
  },
  {
    id: "opencode",
    label: "OpenCode",
    command: "opencode",
    supportLevel: "supported",
    launchEnabled: false,
    configDir: ".opencode",
    runtimeModes: ["terminal"],
    available: true,
    status: "available",
  },
];

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderPanel(options: { embedded?: boolean } = {}) {
  return render(
    <LanguageProvider>
      <QueryClientProvider client={createQueryClient()}>
        <ProjectManagerPanel
          projectId="project-1"
          enabled
          authority={{ canEdit: true, canManage: true, legacySessions: true }}
          embedded={options.embedded}
        />
      </QueryClientProvider>
    </LanguageProvider>,
  );
}

describe("ProjectManagerPanel Copilot-first supervision view", () => {
  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.clearAllMocks();
    getProjectManagerGoalMock.mockResolvedValue({
      goal: {
        id: "g-1",
        projectId: "project-1",
        summary: "交付轻量化任务监工流",
        constraints: [],
        acceptanceCriteria: [],
        status: "active",
        createdAt: 1,
        updatedAt: 1,
      },
    });
    discoverAdaptersMock.mockResolvedValue({ adapters });
    listProjectManagerWorkItemsMock.mockResolvedValue({ workItems });
    listProjectManagerTaskPacketsMock.mockResolvedValue({ taskPackets });
    listProjectManagerStagesMock.mockResolvedValue({ stages });
    listProjectManagerWorkItemLinksMock.mockResolvedValue({ links });
    listProjectManagerLedgerMock.mockResolvedValue({ events: [] });
    getProjectManagerTaskPacketMock.mockResolvedValue({ taskPacket: taskPackets[0] });
    listSessionsMock.mockResolvedValue({ sessions: [] });
    listGoalsMock.mockResolvedValue({ goals: [] });
    getGoalMock.mockResolvedValue({ goal: null, tasks: [] });
    updateProjectManagerWorkItemMock.mockResolvedValue({ workItem: workItems[0] });
    updateProjectManagerWorkItemStatusMock.mockResolvedValue({
      workItem: { ...workItems[0], status: "done" },
    });
    createProjectManagerWorkItemMock.mockResolvedValue({
      workItem: {
        ...workItems[1],
        id: "item-4",
        title: "补充单行速记任务",
      },
    });
    startProjectManagerTaskPacketMock.mockResolvedValue({
      taskPacket: {
        ...taskPackets[1],
        sessionLink: {
          sessionId: "session-2",
          status: "idle",
          aiTool: "claude",
          href: "/sessions/session-2",
        },
        blockedReason: null,
      },
      session: {
        id: "session-2",
        status: "idle",
        name: "Task: 整理需求",
        projectId: "project-1",
        projectName: "project-1",
        aiTool: "claude",
      },
    });
  });

  it("edits the project goal inline and clears it only after confirmation", async () => {
    const goal = {
      id: "g-1", projectId: "project-1", summary: "Original goal", status: "active",
      constraints: ["Keep the API stable"], acceptanceCriteria: ["Existing tests pass"],
      createdAt: 1, updatedAt: 1,
    };
    getProjectManagerGoalMock.mockResolvedValue({ goal });
    updateProjectManagerGoalMock.mockImplementation(async (_id, input) => {
      const updated = { ...goal, ...input };
      getProjectManagerGoalMock.mockResolvedValue({ goal: updated });
      return { goal: updated };
    });
    deleteProjectManagerGoalMock.mockImplementation(async () => {
      getProjectManagerGoalMock.mockResolvedValue({ goal: null });
      return { deleted: true };
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "编辑项目目标" }));
    const summary = screen.getByRole("textbox", { name: "摘要" });
    expect(summary).toHaveProperty("value", goal.summary);
    fireEvent.change(summary, { target: { value: " Reworded goal " } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText("Reworded goal");
    expect(updateProjectManagerGoalMock).toHaveBeenCalledWith("project-1", {
      summary: "Reworded goal", constraints: goal.constraints, acceptanceCriteria: goal.acceptanceCriteria, status: goal.status,
    });

    fireEvent.click(screen.getByRole("button", { name: "清除项目目标" }));
    const confirmation = await screen.findByRole("dialog", { name: "清除项目目标" });
    expect(deleteProjectManagerGoalMock).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.queryByText("Reworded goal")).toBeNull());
    expect(screen.queryByRole("button", { name: "清除项目目标" })).toBeNull();
    expect(deleteProjectManagerGoalMock).toHaveBeenCalledWith("project-1");
    expect(await screen.findByTestId("project-manager-item-item-1")).toBeTruthy();
  });

  it("renders status-grouped tasks with stage/blocker badges, collapses done items in active view, and supports quick-add", async () => {
    renderPanel();

    expect(await screen.findByText("交付轻量化任务监工流")).toBeTruthy();

    const row1 = await screen.findByTestId("project-manager-item-item-1");
    expect(row1.textContent).toContain("实现登录");
    expect(row1.textContent).toContain("编码实现");
    expect(row1.textContent).toContain("被 1 项阻塞");

    // Done item is collapsed by default in active view until expanded.
    expect(screen.queryByTestId("project-manager-item-item-3")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /已完成与取消 \(1\)/ }));
    expect(await screen.findByTestId("project-manager-item-item-3")).toBeTruthy();

    // 1-line quick-add creates a task with title only.
    fireEvent.change(
      screen.getByPlaceholderText("记一条需求或任务，回车添加（或交由 Copilot 拆解）…"),
      {
        target: { value: "补充单行速记任务" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    await waitFor(() => {
      expect(createProjectManagerWorkItemMock).toHaveBeenCalledWith("project-1", {
        title: "补充单行速记任务",
      });
    });
  });

  it("starts a CLI session directly from a todo item after selecting a launchable CLI", async () => {
    renderPanel();

    const todoRow = await screen.findByTestId("project-manager-item-item-2");
    fireEvent.click(within(todoRow).getByRole("button", { name: "启动 CLI" }));

    expect(await screen.findByText("选择 Code CLI")).toBeTruthy();
    const claudeOption = await screen.findByTestId("quick-start-cli-option-claude");
    expect((claudeOption.querySelector("input") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByTestId("quick-start-cli-option-opencode")).toBeNull();

    const confirmButton = screen.getByRole("button", {
      name: "创建任务会话",
    }) as HTMLButtonElement;
    await waitFor(() => expect(confirmButton.disabled).toBe(false));
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(startProjectManagerTaskPacketMock).toHaveBeenCalledWith("project-1", "item-2", {
        aiTool: "claude",
      });
    });
  });

  it("links to the running session instead of offering CLI start and allows 1-click done on personal projects", async () => {
    renderPanel();

    const runningRow = await screen.findByTestId("project-manager-item-item-1");
    expect(within(runningRow).getByText("进入终端")).toBeTruthy();
    expect(within(runningRow).queryByText("启动 CLI")).toBeNull();

    fireEvent.click(within(runningRow).getByRole("button", { name: "标记通过" }));
    await waitFor(() => {
      expect(updateProjectManagerWorkItemStatusMock).toHaveBeenCalledWith("project-1", "item-1", {
        status: "done",
        expectedRevision: 3,
        manualCompletionReason: "所有者已手动验收通过",
      });
    });
  });

  it("keeps shared reviewers read-only and never requests legacy sessions or goals, even on refresh", async () => {
    const client = createQueryClient();
    render(
      <QueryClientProvider client={client}>
        <LanguageProvider>
          <ProjectManagerPanel
            projectId="project-1"
            enabled
            authority={{ canEdit: false, canManage: false, legacySessions: false }}
          />
        </LanguageProvider>
      </QueryClientProvider>,
    );

    const row = await screen.findByTestId("project-manager-item-item-1");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.queryByPlaceholderText("记一条需求或任务，回车添加（或交由 Copilot 拆解）…"),
    ).toBeNull();
    expect(listProjectManagerTaskPacketsMock).not.toHaveBeenCalled();
    expect(listGoalsMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "刷新开发任务" }));
    await waitFor(() => expect(listProjectManagerWorkItemsMock).toHaveBeenCalledTimes(2));
    expect(listProjectManagerTaskPacketsMock).not.toHaveBeenCalled();
    expect(listSessionsMock).not.toHaveBeenCalled();
  });

  it("preserves captured revision for shared-project inline assignments and requires completion note for done", async () => {
    const client = createQueryClient();
    const collaboration = {
      project: {
        id: "project-1",
        name: "Project",
        role: "owner" as const,
        memberCount: 2,
        revision: 1,
        verificationRevision: 1,
        executionEnabled: false,
        verification: null,
      },
      members: [
        {
          userId: "dev",
          email: "dev@test.invalid",
          role: "developer" as const,
          state: "active",
          revision: 1,
        },
        {
          userId: "review",
          email: "review@test.invalid",
          role: "reviewer" as const,
          state: "active",
          revision: 1,
        },
      ],
      tasks: [],
      events: [],
    };
    render(
      <QueryClientProvider client={client}>
        <LanguageProvider>
          <ProjectManagerPanel
            projectId="project-1"
            enabled
            authority={{ canEdit: true, canManage: true, legacySessions: false, collaboration }}
          />
        </LanguageProvider>
      </QueryClientProvider>,
    );

    const row = await screen.findByTestId("project-manager-item-item-1");
    // Starter packs are personal-project only: the Gateway refuses them on shared projects.
    expect(screen.queryByRole("button", { name: "预设任务" })).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "实现登录" }));

    const sheet = await screen.findByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText("负责人"), { target: { value: "dev" } });
    fireEvent.change(within(sheet).getByLabelText("审核人"), { target: { value: "review" } });

    // Background refresh bumps revision to 9; captured revision 3 must be preserved.
    client.setQueriesData(
      { queryKey: ["project-manager", "project-1", "work-items"] },
      { workItems: workItems.map((item) => ({ ...item, revision: 9 })) },
    );

    fireEvent.click(within(sheet).getByRole("button", { name: "保存分配" }));
    await waitFor(() =>
      expect(updateProjectManagerWorkItemMock).toHaveBeenCalledWith(
        "project-1",
        "item-1",
        expect.objectContaining({
          expectedRevision: 3,
          assigneeId: "dev",
          reviewerId: "review",
        }),
      ),
    );

    // Marking done in a shared project prompts for a 1-line completion note.
    fireEvent.click(within(sheet).getByRole("button", { name: "标记通过" }));
    const noteInput = await within(sheet).findByPlaceholderText("简短验收说明（协作项目必填）");
    fireEvent.change(noteInput, { target: { value: "Reviewed and verified" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "确认" }));

    await waitFor(() =>
      expect(updateProjectManagerWorkItemStatusMock).toHaveBeenCalledWith("project-1", "item-1", {
        status: "done",
        expectedRevision: 3,
        manualCompletionReason: "Reviewed and verified",
      }),
    );
  });

  it("keeps the Dev Tasks heading visible standalone but screen-reader-only when embedded under the tab", async () => {
    const { unmount } = renderPanel();
    const heading = await screen.findByRole("heading", { level: 2, name: "开发任务" });
    expect(heading.className).toContain("text-sm");
    expect(heading.className).not.toContain("sr-only");
    unmount();

    renderPanel({ embedded: true });
    const embeddedHeading = await screen.findByRole("heading", { level: 2, name: "开发任务" });
    expect(embeddedHeading.className).toContain("sr-only");
    expect(
      screen.getByText(
        "由 Copilot 维护计划、拆解任务与沉淀验证证据；你只需下达目标、查看进度并确认验收。",
      ),
    ).toBeTruthy();
  });
});

describe("ProjectManagerPanel manual fallback controls", () => {
  const twoStages = [
    stages[0]!,
    { ...stages[0]!, id: "stage-2", name: "测试验证", position: 1 },
  ];
  const extraItem = {
    ...workItems[1]!,
    id: "item-4",
    revision: 5,
    title: "补充接口文档",
  };

  function renderWith(authority: { canEdit: boolean; canManage: boolean; legacySessions: boolean }) {
    return render(
      <LanguageProvider>
        <QueryClientProvider client={createQueryClient()}>
          <ProjectManagerPanel projectId="project-1" enabled authority={authority} />
        </QueryClientProvider>
      </LanguageProvider>,
    );
  }

  async function openItem(title: string, testId: string) {
    const row = await screen.findByTestId(testId);
    fireEvent.click(within(row).getByRole("button", { name: title }));
    return screen.findByRole("dialog", { name: title });
  }

  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.clearAllMocks();
    getProjectManagerGoalMock.mockResolvedValue({ goal: null });
    discoverAdaptersMock.mockResolvedValue({ adapters });
    listProjectManagerWorkItemsMock.mockResolvedValue({ workItems: [...workItems, extraItem] });
    listProjectManagerTaskPacketsMock.mockResolvedValue({ taskPackets });
    listProjectManagerStagesMock.mockResolvedValue({ stages: twoStages });
    listProjectManagerWorkItemLinksMock.mockResolvedValue({ links });
    listProjectManagerLedgerMock.mockResolvedValue({ events: [] });
    getProjectManagerTaskPacketMock.mockResolvedValue({ taskPacket: taskPackets[1] });
    listSessionsMock.mockResolvedValue({ sessions: [] });
    listGoalsMock.mockResolvedValue({ goals: [] });
    getGoalMock.mockResolvedValue({ goal: null, tasks: [] });
    createProjectManagerStageMock.mockResolvedValue({ stage: { ...stages[0]!, id: "stage-3", name: "QA" } });
    updateProjectManagerStageMock.mockResolvedValue({ stage: stages[0] });
    reorderProjectManagerStagesMock.mockResolvedValue({ stages: twoStages });
    deleteProjectManagerStageMock.mockResolvedValue({ stage: stages[0] });
    seedProjectManagerStageTemplateMock.mockResolvedValue({ stages: twoStages });
    addProjectManagerWorkItemDependencyMock.mockResolvedValue({ link: links[0] });
    removeProjectManagerWorkItemDependencyMock.mockResolvedValue({});
    attachProjectManagerWorkItemEvidenceMock.mockResolvedValue({ workItem: workItems[1] });
    updateProjectManagerWorkItemMock.mockResolvedValue({ workItem: { ...workItems[1]!, revision: 2 } });
  });

  it("filters the task list by stage and by backlog", async () => {
    renderWith({ canEdit: true, canManage: true, legacySessions: true });
    const strip = await screen.findByTestId("project-manager-stage-strip");
    await screen.findByTestId("project-manager-item-item-2");

    fireEvent.click(within(strip).getByRole("button", { name: /编码实现/ }));
    expect(screen.getByTestId("project-manager-item-item-1")).toBeTruthy();
    expect(screen.queryByTestId("project-manager-item-item-2")).toBeNull();

    fireEvent.click(within(strip).getByRole("button", { name: /待办池/ }));
    expect(screen.queryByTestId("project-manager-item-item-1")).toBeNull();
    expect(screen.getByTestId("project-manager-item-item-2")).toBeTruthy();
  });

  it("creates, renames, archives, reorders and deletes stages, deleting only after confirmation", async () => {
    renderWith({ canEdit: true, canManage: true, legacySessions: true });
    fireEvent.click(await screen.findByRole("button", { name: "管理阶段" }));
    const dialog = await screen.findByTestId("project-manager-stage-manager");
    const first = within(dialog).getByTestId("project-manager-stage-stage-1");
    const second = within(dialog).getByTestId("project-manager-stage-stage-2");

    expect((within(first).getByRole("button", { name: "上移" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(second).getByRole("button", { name: "下移" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(first).getByRole("button", { name: "下移" }));
    await waitFor(() =>
      expect(reorderProjectManagerStagesMock).toHaveBeenCalledWith("project-1", ["stage-2", "stage-1"]),
    );

    const secondName = within(second).getByRole("textbox", { name: "阶段名称" });
    fireEvent.change(secondName, { target: { value: "   " } });
    fireEvent.blur(secondName);
    expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", "阶段名称不能为空");
    expect(updateProjectManagerStageMock).not.toHaveBeenCalled();

    fireEvent.change(secondName, { target: { value: " 测试与验证 " } });
    fireEvent.blur(secondName);
    await waitFor(() =>
      expect(updateProjectManagerStageMock).toHaveBeenCalledWith("project-1", "stage-2", { name: "测试与验证" }),
    );

    fireEvent.change(within(first).getByRole("combobox", { name: "阶段状态" }), {
      target: { value: "archived" },
    });
    await waitFor(() =>
      expect(updateProjectManagerStageMock).toHaveBeenCalledWith("project-1", "stage-1", { status: "archived" }),
    );

    fireEvent.change(within(dialog).getByPlaceholderText("阶段名称"), { target: { value: "QA" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "新建阶段" }));
    await waitFor(() => expect(createProjectManagerStageMock).toHaveBeenCalledWith("project-1", { name: "QA" }));

    fireEvent.click(within(first).getByRole("button", { name: "删除阶段: 编码实现" }));
    const confirmation = await screen.findByRole("dialog", { name: "删除阶段" });
    expect(deleteProjectManagerStageMock).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(deleteProjectManagerStageMock).toHaveBeenCalledWith("project-1", "stage-1"));
  });

  it("seeds the SDLC template on an empty project and hides stage writes without the manage capability", async () => {
    listProjectManagerStagesMock.mockResolvedValue({ stages: [] });
    const { unmount } = renderWith({ canEdit: true, canManage: true, legacySessions: true });
    fireEvent.click(await screen.findByRole("button", { name: "使用 SDLC 模板" }));
    await waitFor(() => expect(seedProjectManagerStageTemplateMock).toHaveBeenCalledWith("project-1"));
    unmount();

    renderWith({ canEdit: true, canManage: false, legacySessions: true });
    await screen.findByTestId("project-manager-item-item-2");
    expect(screen.queryByTestId("project-manager-stage-strip")).toBeNull();

    listProjectManagerStagesMock.mockResolvedValue({ stages: twoStages });
    cleanup();
    renderWith({ canEdit: true, canManage: false, legacySessions: true });
    await screen.findByTestId("project-manager-stage-strip");
    expect(screen.queryByRole("button", { name: "管理阶段" })).toBeNull();
  });

  it("moves a task to another stage from the detail sheet with its revision", async () => {
    renderWith({ canEdit: true, canManage: true, legacySessions: true });
    const sheet = await openItem("整理需求", "project-manager-item-item-2");
    fireEvent.change(within(sheet).getByRole("combobox", { name: "所属阶段" }), {
      target: { value: "stage-2" },
    });
    await waitFor(() =>
      expect(updateProjectManagerWorkItemMock).toHaveBeenCalledWith("project-1", "item-2", {
        stageId: "stage-2",
        expectedRevision: 1,
      }),
    );
  });

  it("adds and removes blockers with the item revision and only offers cycle-free candidates", async () => {
    renderWith({ canEdit: true, canManage: true, legacySessions: true });
    const sheet = await openItem("实现登录", "project-manager-item-item-1");

    // item-2 already blocks item-1, item-3 is done: only item-4 is offered.
    const picker = within(sheet).getByRole("combobox", { name: "添加前置阻塞" });
    const options = within(picker).getAllByRole("option").map((option) => option.getAttribute("value"));
    expect(options).toEqual(["", "item-4"]);
    fireEvent.change(picker, { target: { value: "item-4" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "添加前置阻塞" }));
    await waitFor(() =>
      expect(addProjectManagerWorkItemDependencyMock).toHaveBeenCalledWith("project-1", "item-1", "item-4", 3),
    );

    fireEvent.click(within(sheet).getByRole("button", { name: "移除阻塞：整理需求" }));
    await waitFor(() =>
      expect(removeProjectManagerWorkItemDependencyMock).toHaveBeenCalledWith("project-1", "item-1", "item-2", 3),
    );
  });

  it("never offers a blocker that would close a cycle and keeps dependencies read-only without manage", async () => {
    renderWith({ canEdit: true, canManage: true, legacySessions: true });
    // item-2 blocks item-1, so item-1 must not become a blocker of item-2.
    const sheet = await openItem("整理需求", "project-manager-item-item-2");
    const picker = within(sheet).getByRole("combobox", { name: "添加前置阻塞" });
    expect(within(picker).getAllByRole("option").map((option) => option.getAttribute("value"))).toEqual([
      "",
      "item-4",
    ]);
    cleanup();

    renderWith({ canEdit: true, canManage: false, legacySessions: true });
    const readOnlySheet = await openItem("实现登录", "project-manager-item-item-1");
    expect(within(readOnlySheet).getByTestId("project-manager-dependencies").textContent).toContain("整理需求");
    expect(within(readOnlySheet).queryByRole("combobox", { name: "添加前置阻塞" })).toBeNull();
    expect(within(readOnlySheet).queryByRole("button", { name: "移除阻塞：整理需求" })).toBeNull();
  });

  it("attaches a manual evidence pointer and refuses unsafe values before sending", async () => {
    renderWith({ canEdit: true, canManage: true, legacySessions: true });
    const sheet = await openItem("整理需求", "project-manager-item-item-2");
    fireEvent.click(within(sheet).getByRole("button", { name: "附加证据" }));
    const form = within(sheet).getByTestId("project-manager-evidence-form");

    fireEvent.click(within(form).getByRole("button", { name: "附加证据" }));
    expect(await within(form).findByRole("alert")).toHaveProperty("textContent", "请填写文件路径。");

    fireEvent.change(within(form).getByRole("combobox", { name: "引用类型" }), { target: { value: "custom" } });
    fireEvent.change(within(form).getByRole("textbox", { name: "类型" }), { target: { value: "note" } });
    fireEvent.change(within(form).getByRole("textbox", { name: "引用" }), { target: { value: "Bearer abc.def" } });
    fireEvent.click(within(form).getByRole("button", { name: "附加证据" }));
    expect(await within(form).findByRole("alert")).toHaveProperty(
      "textContent",
      "请使用短引用或路径，不要粘贴原始输出或密钥。",
    );
    expect(attachProjectManagerWorkItemEvidenceMock).not.toHaveBeenCalled();

    fireEvent.change(within(form).getByRole("combobox", { name: "引用类型" }), { target: { value: "file_path" } });
    fireEvent.change(within(form).getByRole("textbox", { name: "路径" }), { target: { value: "src/login.ts" } });
    fireEvent.click(within(form).getByRole("button", { name: "附加证据" }));
    await waitFor(() =>
      expect(attachProjectManagerWorkItemEvidenceMock).toHaveBeenCalledWith("project-1", "item-2", {
        evidenceRefs: [{ kind: "file_path", path: "src/login.ts" }],
        expectedRevision: 1,
      }),
    );
    await waitFor(() => expect(within(sheet).queryByTestId("project-manager-evidence-form")).toBeNull());
  });

  it("hides manual evidence attach from read-only members", async () => {
    renderWith({ canEdit: false, canManage: false, legacySessions: false });
    const sheet = await openItem("整理需求", "project-manager-item-item-2");
    expect(within(sheet).queryByRole("button", { name: "附加证据" })).toBeNull();
  });

  it("creates a task from a starter pack and opens it", async () => {
    const pack = {
      id: "code-review",
      name: "Code Review",
      description: "Review the current diff.",
      recommendedAdapter: "claude" as const,
      promptFrame: "Review",
      acceptanceChecklist: ["Findings are listed"],
      verificationGuidance: [],
      evidenceFields: [],
    };
    const created = { ...workItems[1]!, id: "item-5", title: "Code Review" };
    listProjectManagerStarterPacksMock.mockResolvedValue({ starterPacks: [pack] });
    createProjectManagerStarterPackTaskPacketMock.mockImplementation(async () => {
      listProjectManagerWorkItemsMock.mockResolvedValue({ workItems: [...workItems, extraItem, created] });
      return { pack, workItem: created, taskPacket: taskPackets[1] };
    });
    renderWith({ canEdit: true, canManage: true, legacySessions: true });

    fireEvent.click(await screen.findByRole("button", { name: "预设任务" }));
    const dialog = await screen.findByTestId("project-manager-starter-packs");
    fireEvent.click(await within(dialog).findByRole("button", { name: "创建任务: Code Review" }));

    await waitFor(() =>
      expect(createProjectManagerStarterPackTaskPacketMock).toHaveBeenCalledWith("project-1", "code-review"),
    );
    expect(await screen.findByRole("dialog", { name: "Code Review" })).toBeTruthy();
    expect(screen.queryByTestId("project-manager-starter-packs")).toBeNull();
  });
});
