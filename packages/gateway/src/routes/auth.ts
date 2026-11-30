import { randomBytes } from "node:crypto";
import {TeamInvitations} from '../services/teams/invitations.js';
import {CollaborationError} from '../services/collaboration/types.js';
import {revokeUserCredentials} from '../auth/credential-epoch.js';
import type {RuntimeAuthorizationInvalidator} from '../services/runtime-authorization-invalidation.js';
import { Router, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";

import { signJwt } from "../auth/jwt.js";
import { authenticate, SESSION_COOKIE_NAME, type AuthenticatedRequest } from "../auth/middleware.js";
import {
  createAuthSession,
  revokeSessionByToken,
  SESSION_ABSOLUTE_TTL_MS
} from "../auth/session-service.js";
import { AuthSessionRepository } from "../db/repositories/auth-session-repository.js";
import { AuthInviteRepository } from "../db/repositories/auth-invite-repository.js";
import type { User, UserRepository } from "../db/repositories/user-repository.js";
import type { Database } from "../db/types.js";
import { createRateLimiter } from "../middleware/rate-limit.js";
import { ConflictError } from "../middleware/errors.js";
import { isDirectLoopbackRequest, isLocalBootstrapRequest, localConsoleOrigin } from "../lib/request-origin.js";
import { redactSensitiveErrorMessage } from "../lib/redaction.js";
import type { LocalAccountRecovery } from "../services/local-account-recovery.js";

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  inviteCode: z.string().trim().min(6).max(64).optional(),
  recoveryKey: z.string().max(256).optional()
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8)
});

const resetPasswordSchema = z.object({
  email: z.string().email(),
  recoveryKey: z.string().min(1).max(256),
  newPassword: z.string().min(8)
});

const invalidCredentialsResponse = { code: 1, message: "Invalid credentials" };
const invalidRegistrationCredentialsResponse = {
  code: 1,
  message: "Invalid registration credentials"
};

export type RegistrationMode = "open" | "off" | "invite";

export interface AuthRouterOptions {
  db?: Database;
  invalidator?: RuntimeAuthorizationInvalidator | undefined;
  /**
   * Static mode or a getter resolved per request — the runtime settings page
   * can flip registration mode without a Gateway restart.
   */
  registrationMode?: RegistrationMode | (() => RegistrationMode);
  accountRecovery?: LocalAccountRecovery;
  /** Allows loopback-only single-user bootstrap (`forgebadger start --local`). */
  localSingleUser?: boolean;
  localWebOrigin?: string | undefined;
}

export function createAuthRouter(
  userRepository: UserRepository,
  jwtSecret: string,
  options: AuthRouterOptions = {}
): Router {
  const router = Router();
  const db = options.db;
  const getRegistrationMode = (): RegistrationMode => {
    const value = options.registrationMode;
    if (typeof value === "function") return value();
    return value ?? "open";
  };

  // Rate-limit credential-bearing endpoints by remote address: brute force
  // and credential-stuffing protection for login/register, and unbounded
  // account-creation for register. Generous enough for test suites and CI.
  const authLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });
  const recoveryLimiter = createRateLimiter({ windowMs: 15 * 60_000, maxRequests: 5 });

  const localWebOrigin = options.localWebOrigin ?? localConsoleOrigin();

  router.get("/bootstrap-status", (req, res) => {
    const enabled = Boolean(options.localSingleUser && isLocalBootstrapRequest(req, localWebOrigin)
      && userRepository.count() <= 1);
    res.set("Cache-Control", "no-store").json({ code: 0, data: { localSingleUser: enabled }, message: "" });
  });

  router.post("/local-bootstrap", authLimiter, async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!options.localSingleUser) {
      res.status(403).json({
        code: 1,
        message: "Local single-user mode is not enabled",
        details: { code: "LOCAL_SINGLE_USER_DISABLED" }
      });
      return;
    }
    if (!isLocalBootstrapRequest(req, localWebOrigin)) {
      res.status(403).json({
        code: 1,
        message: "Local single-user sign-in requires the configured local console or a direct loopback CLI",
        details: { code: "LOCAL_SINGLE_USER_LOOPBACK_REQUIRED" }
      });
      return;
    }

    try {
      const initialPasswordHash = userRepository.count() === 0
        ? await bcrypt.hash(randomBytes(32).toString("hex"), 10)
        : undefined;
      const selectOrCreate = () => {
        const users = userRepository.list();
        if (users.length > 1) throw new ConflictError("Multiple accounts exist; sign in with email and password");
        if (users[0]) return { user: users[0], bootstrapped: false };
        if (!initialPasswordHash) throw new ConflictError("Local account changed; try signing in again");
        const user = userRepository.create("local@forgebadger.localhost", initialPasswordHash, { role: "admin" });
        return { user, bootstrapped: true };
      };
      const { user, bootstrapped } = db ? db.transaction(selectOrCreate).immediate() : selectOrCreate();
      if (user.status !== "active") {
        res.status(403).json({ code: 1, message: "Account is disabled" });
        return;
      }
      await respondWithCredentials(res, user, jwtSecret, options, req, 200, { bootstrapped });
    } catch (error) {
      if (error instanceof ConflictError) {
        res.status(409).json({
          code: 1,
          message: error.message,
          details: { code: "LOCAL_SINGLE_USER_MULTI_TENANT_CONFLICT" }
        });
        return;
      }
      next(error);
    }
  });

  const teamToken=z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
  const invitationError=(res:Response,error:unknown)=>{const typed=error instanceof CollaborationError,invalid=error instanceof z.ZodError;const code=typed?error.code:invalid?'INVALID_INPUT':'TEAM_INVITATION_FAILED';res.status(typed?error.status:invalid?400:409).json({code:1,message:code,details:{code}});};
  router.post('/team-invitations/inspect',authLimiter,(req,res)=>{try{if(!db)throw new CollaborationError(503,'AUTH_STORAGE_UNAVAILABLE');const b=z.object({token:teamToken}).strict().parse(req.body);res.json({code:0,data:new TeamInvitations(db).inspect(b.token,getRegistrationMode()!=='off'&&userRepository.count()>0),message:''});}catch(error){invitationError(res,error);}});
  router.post('/team-invitations/register',authLimiter,async(req,res)=>{try{
   if(!db)throw new CollaborationError(503,'AUTH_STORAGE_UNAVAILABLE');if(getRegistrationMode()==='off')throw new CollaborationError(403,'REGISTRATION_DISABLED');
   const b=z.object({token:teamToken,email:z.string().email().max(254),password:z.string().min(8).max(1024)}).strict().parse(req.body),invitations=new TeamInvitations(db);
   invitations.valid(b.token);const passwordHash=await bcrypt.hash(b.password,10);
   const joined=invitations.register(b.token,b.email,passwordHash);
   await respondWithCredentials(res,joined.user,jwtSecret,options,req,201,{team:joined.team,membership:joined.membership});
  }catch(error){invitationError(res,error);}});

  router.post("/register", authLimiter, async (req, res) => {
    const parseResult = registerSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }

    const { email, password, inviteCode, recoveryKey } = parseResult.data;

    if (options.accountRecovery && !isDirectLoopbackRequest(req)) {
      res.status(403).json({ code: 1, message: "Registration is only available locally" });
      return;
    }
    if (options.accountRecovery && !options.accountRecovery.isValid(recoveryKey ?? "")) {
      res.status(401).json(invalidRegistrationCredentialsResponse);
      return;
    }

    try {
      const passwordHash = await bcrypt.hash(password, 10);
      const register = () => {
        // Resolve administrator eligibility and redeem any invite in the same
        // write transaction as account creation, including during local bootstrap.
        const isFirstUser = userRepository.count() === 0;
        const mode = getRegistrationMode();
        if (!isFirstUser && mode === "off") {
          throw new RegistrationGateError("Registration is disabled");
        }
        const invite = !isFirstUser && mode === "invite" && db
          ? requireValidInvite(db, inviteCode)
          : undefined;
        if (userRepository.findByEmail(email)) {
          throw new ConflictError("Email already registered");
        }
        const user = userRepository.create(email, passwordHash, { role: isFirstUser ? "admin" : "user" });
        if (invite && db) new AuthInviteRepository(db).redeem(invite.id, user.id);
        return user;
      };
      const user = db ? db.transaction(register).immediate() : register();

      await respondWithCredentials(res, user, jwtSecret, options, req, 201);
    } catch (error) {
      const status = error instanceof RegistrationGateError ? 403 : error instanceof ConflictError ? 409 : 500;
      res.status(status).json({
        code: 1,
        message: error instanceof Error ? redactSensitiveErrorMessage(error.message) : "Registration failed"
      });
    }
  });

  router.post("/login", authLimiter, async (req, res) => {
    const parseResult = loginSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }

    const { email, password } = parseResult.data;
    const user = userRepository.findByEmail(email);

    if (!user) {
      res.status(401).json(invalidCredentialsResponse);
      return;
    }

    if (!(await bcrypt.compare(password, user.passwordHash))) {
      res.status(401).json(invalidCredentialsResponse);
      return;
    }
    if (user.status !== "active") {
      res.status(403).json({ code: 1, message: "User disabled" });
      return;
    }

    await respondWithCredentials(res, user, jwtSecret, options, req, 200);
  });

  router.get("/me", authenticate, (req, res) => {
    const userId = (req as unknown as AuthenticatedRequest).userId;
    const user = userRepository.findById(userId);
    if (!user) {
      res.status(404).json({ code: 1, message: "User not found" });
      return;
    }
    if (user.status !== "active") {
      res.status(403).json({ code: 1, message: "User disabled" });
      return;
    }
    res.status(200).json({
      code: 0,
      data: toPublicUser(user),
      message: ""
    });
  });

  router.post("/logout", authenticate, (req, res) => {
    const token = (req as unknown as AuthenticatedRequest).authToken;
    if (db && token) {
      revokeSessionByToken(db, token);
    }
    clearSessionCookie(res);
    res.status(200).json({ code: 0, data: {}, message: "" });
  });

  router.post("/change-password", authLimiter, authenticate, async (req, res) => {
    const parseResult = changePasswordSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }
    if (!db) {
      res.status(500).json({ code: 1, message: "Auth storage unavailable" });
      return;
    }

    const userId = (req as unknown as AuthenticatedRequest).userId;
    const user = userRepository.findById(userId);
    if (!user) {
      res.status(401).json(invalidCredentialsResponse);
      return;
    }
    if (!(await bcrypt.compare(parseResult.data.currentPassword, user.passwordHash))) {
      res.status(401).json({ code: 1, message: "Current password is incorrect" });
      return;
    }

    const passwordHash = await bcrypt.hash(parseResult.data.newPassword, 10);
    db.transaction(()=>{userRepository.updatePassword(userId,passwordHash);revokeUserCredentials(db,userId);})();
    options.invalidator?.invalidate({scope:"user",userId});
    clearSessionCookie(res);
    res.status(200).json({ code: 0, data: { revokedSessions: true }, message: "" });
  });

  router.post("/reset-password", recoveryLimiter, async (req, res) => {
    const parseResult = resetPasswordSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ code: 1, message: "Invalid input" });
      return;
    }
    if (!isDirectLoopbackRequest(req)) {
      res.status(403).json({ code: 1, message: "Account recovery is only available locally" });
      return;
    }
    if (!db || !options.accountRecovery) {
      res.status(503).json({ code: 1, message: "Account recovery unavailable" });
      return;
    }

    const { email, recoveryKey, newPassword } = parseResult.data;
    const user = userRepository.findByEmail(email);
    const passwordHash = await bcrypt.hash(newPassword, 10);
    if (
      !user ||
      user.status !== "active" ||
      !options.accountRecovery.consume(recoveryKey)
    ) {
      res.status(401).json({ code: 1, message: "Invalid recovery credentials" });
      return;
    }

    db.transaction(() => {
      userRepository.updatePassword(user.id, passwordHash);
      revokeUserCredentials(db,user.id);
    })();
    options.invalidator?.invalidate({scope:"user",userId:user.id});
    clearSessionCookie(res);
    res.status(200).json({
      code: 0,
      data: { revokedSessions: true, recoveryKeyRotated: true },
      message: ""
    });
  });

  router.get("/sessions", authenticate, (req, res) => {
    if (!db) {
      res.status(500).json({ code: 1, message: "Auth storage unavailable" });
      return;
    }
    const authReq = req as unknown as AuthenticatedRequest;
    const sessions = new AuthSessionRepository(db).listByUser(authReq.userId);
    res.status(200).json({
      code: 0,
      data: {
        sessions: sessions.map((session) => ({
          id: session.id,
          createdAt: session.createdAt,
          lastSeenAt: session.lastSeenAt,
          expiresAt: session.expiresAt,
          userAgent: session.userAgent,
          current: session.id === authReq.sessionId
        }))
      },
      message: ""
    });
  });

  router.delete("/sessions/:id", authenticate, (req, res) => {
    if (!db) {
      res.status(500).json({ code: 1, message: "Auth storage unavailable" });
      return;
    }
    const authReq = req as unknown as AuthenticatedRequest;
    const revoked = new AuthSessionRepository(db).deleteByIdAndUser(
      req.params.id ?? "",
      authReq.userId
    );
    if (!revoked) {
      res.status(404).json({ code: 1, message: "Session not found" });
      return;
    }
    if (req.params.id === authReq.sessionId) {
      clearSessionCookie(res);
    }
    res.status(200).json({ code: 0, data: { revoked: 1 }, message: "" });
  });

  router.delete("/sessions", authenticate, (req, res) => {
    if (!db) {
      res.status(500).json({ code: 1, message: "Auth storage unavailable" });
      return;
    }
    const authReq = req as unknown as AuthenticatedRequest;
    const repository = new AuthSessionRepository(db);
    const revoked = authReq.sessionId
      ? repository.deleteAllByUserExcept(authReq.userId, authReq.sessionId)
      : repository.deleteAllByUser(authReq.userId);
    res.status(200).json({ code: 0, data: { revoked }, message: "" });
  });

  return router;
}

class RegistrationGateError extends Error {}

function requireValidInvite(db: Database, inviteCode: string | undefined): { id: string } {
  if (!inviteCode) {
    throw new RegistrationGateError("An invite code is required to register");
  }
  const invite = new AuthInviteRepository(db).findByCode(inviteCode);
  if (!invite || invite.usedAt !== null || invite.expiresAt.getTime() <= Date.now()) {
    throw new RegistrationGateError("Invalid or expired invite code");
  }
  return { id: invite.id };
}

/**
 * Issues sign-in credentials: an opaque auth session (plus httpOnly cookie)
 * when session storage is available, or a legacy JWT otherwise (test
 * harnesses without a mounted DB).
 */
async function respondWithCredentials(
  res: Response,
  user: User,
  jwtSecret: string,
  options: AuthRouterOptions,
  req: Request,
  status: number,
  extra:Record<string,unknown>={}
): Promise<void> {
  let token: string;
  if (options.db) {
    const userAgentHeader = req.headers["user-agent"];
    const userAgent = typeof userAgentHeader === "string" ? userAgentHeader : null;
    const { token: sessionToken } = createAuthSession(options.db, {
      userId: user.id,
      userAgent
    });
    token = sessionToken;
    // `req.secure` is true for direct TLS and, with FORGEBADGER_TRUST_PROXY,
    // for requests a local HTTPS reverse proxy forwarded. Plain loopback HTTP
    // keeps working without the flag.
    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "strict",
      secure: req.secure,
      path: "/",
      maxAge: SESSION_ABSOLUTE_TTL_MS
    });
  } else {
    token = signJwt({ userId: user.id, email: user.email }, jwtSecret);
  }
  res.status(status).json({
    code: 0,
    data: { token, user: toPublicUser(user),...extra },
    message: ""
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, { httpOnly: true, sameSite: "strict", path: "/" });
}

function toPublicUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    status: user.status
  };
}
