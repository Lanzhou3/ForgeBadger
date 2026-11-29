/**
 * Project graph tools for the Copilot harness — read-only access to a
 * project's local CodeGraph index. Lets the model answer "who calls this",
 * "what breaks if we touch X", and "which symbols do these changed files
 * affect" from real dependency data instead of guessing.
 *
 * All queries go through the native tenant-scoped platform-access service.
 */
import { z } from "zod";
import {
  getProjectGraphAffectedPaths,
  getProjectGraphSymbol,
  getProjectGraphSymbolImpact,
  searchProjectGraphSymbols
} from "../platform-access.js";
import type { AgentTool, AgentToolContext } from "../tool-registry.js";

const searchInput = z.object({
  projectId: z.string().min(1).max(128),
  q: z.string().trim().min(1).max(100),
  kind: z.string().trim().min(1).max(32).optional(),
  limit: z.number().int().min(1).max(20).optional()
}).strict();

const symbolDetailInput = z.object({
  projectId: z.string().min(1).max(128),
  symbolId: z.string().min(1).max(256)
}).strict();

const graphPaths = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(256)
      .refine((value) => !value.startsWith("/") && !value.split("/").includes(".."), {
        message: "paths must be project-relative without traversal segments"
      })
  )
  .min(1)
  .max(50);

const impactInput = z.object({
  projectId: z.string().min(1).max(128),
  symbolId: z.string().min(1).max(256).optional(),
  paths: graphPaths.optional(),
  depth: z.number().int().min(1).max(3).optional()
}).strict().refine((value) => (value.symbolId === undefined) !== (value.paths === undefined), {
  message: "pass exactly one of symbolId or paths"
});

const affectedPathsInput = z.object({
  projectId: z.string().min(1).max(128),
  paths: graphPaths,
  depth: z.number().int().min(1).max(3).optional()
}).strict();

export function createGraphTools(): AgentTool[] {
  return [
    {
      name: "project_graph_search",
      description:
        "Search code symbols in one project's CodeGraph index by name (functions, classes, interfaces, routes). Returns symbol ids usable with project_graph_symbol_detail / project_graph_impact. Unavailable when the project has no index (codegraph init not run).",
      risk: "read",
      requiresApproval: false,
      inputSchema: searchInput,
      async execute(input, context) {
        const parsed = searchInput.parse(input);
        const result = searchProjectGraphSymbols(context.db, context.userId, parsed.projectId, {
          q: parsed.q,
          ...(parsed.kind !== undefined ? { kind: parsed.kind } : {}),
          ...(parsed.limit !== undefined ? { limit: parsed.limit } : {})
        });
        return result;
      }
    },
    {
      name: "project_graph_symbol_detail",
      description:
        "Get one code symbol's definition (file + line) plus its direct callers and callees from the project's CodeGraph index.",
      risk: "read",
      requiresApproval: false,
      inputSchema: symbolDetailInput,
      async execute(input, context) {
        const parsed = symbolDetailInput.parse(input);
        return getProjectGraphSymbol(context.db, context.userId, parsed.projectId, parsed.symbolId);
      }
    },
    {
      name: "project_graph_impact",
      description:
        "Compute the blast radius of a change up to `depth` hops (reverse call/reference closure, with affected file paths and lines). Pass exactly one of symbolId (one code symbol) or paths (project-relative files, e.g. from git status, for the symbols those files affect).",
      risk: "read",
      requiresApproval: false,
      inputSchema: impactInput,
      async execute(input, context) {
        const parsed = impactInput.parse(input);
        const depth = parsed.depth ?? 2;
        if (parsed.paths) return getProjectGraphAffectedPaths(context.db, context.userId, parsed.projectId, parsed.paths, depth);
        return getProjectGraphSymbolImpact(context.db, context.userId, parsed.projectId, parsed.symbolId!, depth);
      }
    },
    {
      name: "project_graph_affected_paths",
      description:
        "Compute which code symbols are affected by changes to given files (project-relative paths, e.g. from git status): multi-file reverse blast radius with per-symbol depth.",
      risk: "read",
      requiresApproval: false,
      inputSchema: affectedPathsInput,
      async execute(input, context) {
        const parsed = affectedPathsInput.parse(input);
        const depth = parsed.depth ?? 2;
        return getProjectGraphAffectedPaths(context.db, context.userId, parsed.projectId, parsed.paths, depth);
      }
    }
  ];
}
