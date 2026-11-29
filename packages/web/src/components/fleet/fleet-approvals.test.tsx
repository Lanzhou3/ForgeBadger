// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import * as api from "@/lib/fleet-api";
import { FleetApprovals } from "./fleet-approvals";
import { fleetTask } from "./fleet-fixtures";

vi.mock("@/lib/fleet-api", async (original) => ({
  ...await original<typeof import("@/lib/fleet-api")>(),
  listFleetApprovals: vi.fn(), decideFleetApproval: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const approval = (patch: Partial<api.FleetApproval> = {}): api.FleetApproval => ({
  id: "a1", runId: "r1", tool: "fleet_dispatch_task", input: { taskId: "t1", instructions: "Implement the retry" }, taskId: "t1",
  status: "pending", createdAt: 1, decidedAt: null, ...patch,
});
const mount = () => render(
  <LanguageProvider>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <FleetApprovals fleetId="f1" tasks={[fleetTask({ id: "t1", seq: 3, description: "Retry worker" })]} pollMs={false} />
    </QueryClientProvider>
  </LanguageProvider>,
);

beforeEach(() => { cleanup(); vi.resetAllMocks(); });
afterEach(cleanup);

it("lists a pending call with its task and approves it", async () => {
  vi.mocked(api.listFleetApprovals).mockResolvedValue({ approvals: [approval(), approval({ id: "old", status: "executed" })] });
  vi.mocked(api.decideFleetApproval).mockResolvedValue({ approval: approval({ status: "approved" }) });
  mount();
  expect(await screen.findByText("派发任务")).toBeTruthy();
  expect(screen.getByText("#3 Retry worker")).toBeTruthy();
  expect(screen.getByText("Implement the retry")).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "批准" }));
  await waitFor(() => expect(api.decideFleetApproval).toHaveBeenCalledWith("f1", "a1", "approved"));
});

it("rejects, and shows an approved call as queued", async () => {
  vi.mocked(api.listFleetApprovals).mockResolvedValue({ approvals: [approval(), approval({ id: "a2", status: "approved" })] });
  vi.mocked(api.decideFleetApproval).mockResolvedValue({ approval: approval({ status: "rejected" }) });
  mount();
  expect(await screen.findByText("已批准，下次旗舰运行时执行")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
  await waitFor(() => expect(api.decideFleetApproval).toHaveBeenCalledWith("f1", "a1", "rejected"));
});

it("renders nothing without open calls", async () => {
  vi.mocked(api.listFleetApprovals).mockResolvedValue({ approvals: [approval({ status: "rejected" })] });
  const { container } = mount();
  await waitFor(() => expect(api.listFleetApprovals).toHaveBeenCalledTimes(1));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(container.querySelector("section")).toBeNull();
});
