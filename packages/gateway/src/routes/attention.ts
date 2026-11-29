import { Router } from "express";
import { z } from "zod";

import { authenticate, type AuthenticatedRequest } from "../auth/middleware.js";
import type { Database } from "../db/types.js";
import {
  buildAttentionInbox,
  dismissAttentionItem,
  restoreAttentionItem,
  snoozeAttentionItem,
} from "../services/attention-inbox.js";
import type { ForgeBadgerEventBus } from "../services/event-bus.js";

const triageKeySchema = z.object({
  itemKey: z.string().trim().min(1).max(200),
}).strict();

const snoozeSchema = z.object({
  itemKey: z.string().trim().min(1).max(200),
  durationMinutes: z.number().int().min(5).max(1440).optional().default(30),
}).strict();

export function createAttentionRoutes(
  db: Database,
  eventBus?: ForgeBadgerEventBus,
): Router {
  const router = Router();
  router.use(authenticate);

  router.get("/inbox", async (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const includeSnoozed = req.query.includeSnoozed === "true" || req.query.includeSnoozed === "1";
    try {
      const inbox = await buildAttentionInbox(db, userId, eventBus, { includeSnoozed });
      res.json({ code: 0, data: inbox, message: "" });
    } catch (error) {
      res.status(500).json({
        code: 1,
        message: error instanceof Error ? error.message : "Failed to load attention inbox",
      });
    }
  });

  router.post("/snooze", (req, res) => {
    const parsed = snoozeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ code: 1, message: "Invalid snooze input" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const result = snoozeAttentionItem(db, userId, parsed.data.itemKey, parsed.data.durationMinutes);
    res.json({ code: 0, data: result, message: "" });
  });

  router.post("/dismiss", (req, res) => {
    const parsed = triageKeySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ code: 1, message: "Invalid dismiss input" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const result = dismissAttentionItem(db, userId, parsed.data.itemKey);
    res.json({ code: 0, data: result, message: "" });
  });

  router.post("/restore", (req, res) => {
    const parsed = triageKeySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ code: 1, message: "Invalid restore input" });
      return;
    }
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const result = restoreAttentionItem(db, userId, parsed.data.itemKey);
    res.json({ code: 0, data: result, message: "" });
  });

  return router;
}
