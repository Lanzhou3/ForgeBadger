import { describe, expect, it } from "vitest";

import type { ProjectManagerWorkItem, ProjectManagerWorkItemLink } from "@/lib/api";
import { dependencyCandidates } from "./utils";

function workItem(id: string, status: ProjectManagerWorkItem["status"] = "todo"): ProjectManagerWorkItem {
  return {
    id,
    projectId: "p",
    title: id,
    description: null,
    status,
    priority: 0,
    acceptanceCriteria: [],
    evidenceRefCount: 0,
    evidenceRefs: [],
    stageId: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

function link(blocker: string, blocked: string): ProjectManagerWorkItemLink {
  return { id: `${blocker}->${blocked}`, projectId: "p", blockerWorkItemId: blocker, blockedWorkItemId: blocked, createdAt: 0 };
}

describe("dependencyCandidates", () => {
  it("excludes the item itself, existing blockers, finished items and anything it blocks transitively", () => {
    // a blocks b, b blocks c; d already blocks a; e is done; f is free.
    const items = ["a", "b", "c", "d", "f"].map((id) => workItem(id)).concat(workItem("e", "done"));
    const links = [link("a", "b"), link("b", "c"), link("d", "a")];
    expect(dependencyCandidates("a", items, links).map((item) => item.id)).toEqual(["f"]);
  });

  it("allows upstream items that do not close a cycle", () => {
    const items = ["a", "b", "c"].map((id) => workItem(id));
    const links = [link("a", "b")];
    expect(dependencyCandidates("b", items, links).map((item) => item.id)).toEqual(["c"]);
    expect(dependencyCandidates("c", items, links).map((item) => item.id)).toEqual(["a", "b"]);
  });
});
