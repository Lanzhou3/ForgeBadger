// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import type { CopilotTodo } from "@/lib/copilot-api";
import { CopilotTodoPanel } from "./CopilotTodoPanel";

const todos: CopilotTodo[] = [
  { title: "Read the code", status: "completed" },
  { title: "Rewrite the handler", status: "in_progress" },
  { title: "Wait for CI", status: "blocked", note: "Runner offline" },
  { title: "Add tests", status: "pending" },
];

function mount(items: CopilotTodo[], running = true) {
  return render(<LanguageProvider><CopilotTodoPanel items={items} running={running} /></LanguageProvider>);
}

afterEach(cleanup);

describe("CopilotTodoPanel", () => {
  it("collapses to progress plus the current item and expands to the whole list", () => {
    mount(todos);
    const toggle = screen.getByRole("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("1/4");
    expect(toggle.textContent).toContain("Rewrite the handler");
    expect(screen.queryByRole("list")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const items = screen.getAllByRole("listitem");
    expect(items.map(item => item.textContent)).toEqual([
      expect.stringContaining("Read the code"),
      expect.stringContaining("Rewrite the handler"),
      expect.stringContaining("Runner offline"),
      expect.stringContaining("Add tests"),
    ]);
  });

  it("shows a blocked item as current when nothing is in progress", () => {
    mount(todos.map(todo => todo.status === "in_progress" ? { ...todo, status: "completed" as const } : todo));
    expect(screen.getByRole("button").textContent).toContain("Wait for CI");
  });

  it("renders nothing for an empty list, or a finished list once no run is in flight", () => {
    const finished = todos.map(todo => ({ ...todo, status: "completed" as const }));
    const { container, rerender } = mount([]);
    expect(container.innerHTML).toBe("");
    rerender(<LanguageProvider><CopilotTodoPanel items={finished} running /></LanguageProvider>);
    expect(screen.getByRole("button").textContent).toContain("4/4");
    rerender(<LanguageProvider><CopilotTodoPanel items={finished} running={false} /></LanguageProvider>);
    expect(container.innerHTML).toBe("");
  });
});
