import { describe, expect, it } from "vitest";

import type { ProjectManagerWorkItem, ProjectManagerWorkItemLink } from "@/lib/api";
import { buildEvidenceRef, createEvidenceDraft, dependencyCandidates } from "./utils";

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

describe("buildEvidenceRef", () => {
  it("builds a file path pointer with only allowed fields", () => {
    const result = buildEvidenceRef({ ...createEvidenceDraft("file_path"), path: " src/a.ts ", label: " Login " });
    expect(result).toEqual({ ok: true, ref: { kind: "file_path", path: "src/a.ts", label: "Login" } });
  });

  it("derives session and terminal snapshot refs from the session id", () => {
    expect(buildEvidenceRef({ ...createEvidenceDraft("session"), sessionId: "s-1" })).toEqual({
      ok: true,
      ref: { kind: "session", ref: "session:s-1", sessionId: "s-1" },
    });
    expect(buildEvidenceRef({ ...createEvidenceDraft("terminal_snapshot"), sessionId: "s-1" })).toEqual({
      ok: true,
      ref: { kind: "terminal_snapshot", ref: "terminal-snapshot:s-1:latest", sessionId: "s-1" },
    });
  });

  it("requires the field each reference type points at", () => {
    expect(buildEvidenceRef(createEvidenceDraft("file_path"))).toEqual({
      ok: false,
      errorKey: "projects.projectManagerEvidencePathRequired",
    });
    expect(buildEvidenceRef(createEvidenceDraft("session"))).toEqual({
      ok: false,
      errorKey: "projects.projectManagerEvidenceSessionRequired",
    });
    expect(buildEvidenceRef({ ...createEvidenceDraft("custom"), ref: "x" })).toEqual({
      ok: false,
      errorKey: "projects.projectManagerEvidenceKindRequired",
    });
    expect(buildEvidenceRef({ ...createEvidenceDraft("custom"), kind: "test" })).toEqual({
      ok: false,
      errorKey: "projects.projectManagerEvidenceReferenceRequired",
    });
  });

  it("refuses kinds reserved for the delivery flow, in any case", () => {
    for (const kind of ["delivery", "Verified", "VERIFICATION", " integrated "]) {
      expect(buildEvidenceRef({ ...createEvidenceDraft("custom"), kind, ref: "x" })).toEqual({
        ok: false,
        errorKey: "projects.pmErrorReservedEvidence",
      });
    }
  });

  it("refuses secrets, raw output and multi-line payloads", () => {
    const unsafe = [
      "sk-abc123456",
      "Bearer xyz.abc",
      "eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl",
      "api_key=abc",
      "line one\nline two",
      "$ npm test",
      "stdout of the run",
    ];
    for (const ref of unsafe) {
      expect(buildEvidenceRef({ ...createEvidenceDraft("custom"), kind: "note", ref })).toEqual({
        ok: false,
        errorKey: "projects.projectManagerEvidenceUnsafeValue",
      });
    }
  });
});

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
