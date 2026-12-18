import { COOKIE_NAME } from "@shared/const";
import { randomUUID } from "node:crypto";
import { nextSessionDeadline } from "../../../shared/session-deadline";
import bcrypt from "bcrypt";
import type { Request } from "express";
import { jwtVerify, SignJWT } from "jose";
import type { User } from "../../../drizzle/schema";
import { eq } from "drizzle-orm";
import { workers } from "../../../drizzle/schema";
import { MIN_PASSWORD_LENGTH, PASSWORD_LENGTH_MESSAGE, USERNAME_MESSAGE, USERNAME_PATTERN, normalizeUsername } from "../../../shared/access-control";
import { getDb } from "../../shared/db";
import { loadUserAccess } from "../users/access.repository";
import type { AuthorizedUser } from "../../shared/rbac";
import { ENV } from "../../_core/env";
import {
  getAllUsers,
  getUserByEmail,
  getUserByLogin,
  getUserByOpenId,
  insertLocalUser,
  upsertUser,
} from "../users/users.repository";

/**
 * ============================================================================
 * Auth Service — مصادقة محلية (Email + Password + JWT)
 * ----------------------------------------------------------------------------
 * لا اعتماد على أي مزوّد خارجي. الجلسة عبارة عن JWT موقّع بـ JWT_SECRET
 * يُحفظ في كوكي httpOnly باسم COOKIE_NAME ويُقرأ في _core/context.ts.
 * ============================================================================
 */

const JWT_SECRET = ENV.cookieSecret;
const SALT_ROUNDS = 10;
const ACCESS_TOKEN_EXPIRY = "15m";
const REFRESH_TOKEN_EXPIRY = "7d";
/** مدة جلسة الكوكي */
const LEGACY_SESSION_SECONDS = 7 * 24 * 60 * 60;

export class AuthError extends Error {
  constructor(
    public code: "UNAUTHORIZED" | "BAD_REQUEST" | "CONFLICT",
    message: string
  ) {
    super(message);
    this.name = "AuthError";
  }
}

function getSecret() {
  if (!JWT_SECRET) {
    throw new Error(
      "JWT_SECRET is not set — local auth cannot sign or verify tokens"
    );
  }
  return new TextEncoder().encode(JWT_SECRET);
}

// ---------------------------------------------------------------------------
// كلمات المرور
// ---------------------------------------------------------------------------

/** Hash a password using bcrypt */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, SALT_ROUNDS);
}

/** Compare a password with its hash */
export async function comparePassword(
  password: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// ---------------------------------------------------------------------------
// JWT
// ---------------------------------------------------------------------------

/** Create JWT access token */
export async function createAccessToken(userId: number): Promise<string> {
  return new SignJWT({ userId })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime(ACCESS_TOKEN_EXPIRY)
    .sign(getSecret());
}

/** Create JWT refresh token */
export async function createRefreshToken(userId: number): Promise<string> {
  return new SignJWT({ userId, type: "refresh" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime(REFRESH_TOKEN_EXPIRY)
    .sign(getSecret());
}

/** توكن الجلسة المحفوظ في الكوكي */
export async function createSessionToken(userId: number, sessionVersion = 0, now = Date.now()): Promise<string> {
  return new SignJWT({ userId, type: "session", sessionVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(Math.floor(now / 1000))
    .setExpirationTime(nextSessionDeadline(now) / 1000)
    .sign(getSecret());
}

/** Verify and decode JWT token */
export async function verifyToken(
  token: string
): Promise<{ userId: number; type?: string; sessionVersion: number; expiresAt?: number } | null> {
  try {
    const { payload } = await jwtVerify(token, getSecret(), {
      algorithms: ["HS256"],
    });
    if (!Number.isSafeInteger(payload.userId)) return null;
    let expiresAt = payload.exp && payload.exp * 1000;
    if (payload.type === "session") {
      if (!payload.exp) return null;
      // Pre-upgrade sessions had no iat and a fixed seven-day lifetime.
      const issuedAt = (payload.iat ?? payload.exp - LEGACY_SESSION_SECONDS) * 1000;
      expiresAt = Math.min(payload.exp * 1000, nextSessionDeadline(issuedAt));
      if (Date.now() >= expiresAt) return null;
    }
    return {
      userId: payload.userId as number,
      type: payload.type as string | undefined,
      sessionVersion: (payload.sessionVersion ?? 0) as number,
      expiresAt,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// المصادقة على الطلبات (تُستدعى من _core/context.ts)
// ---------------------------------------------------------------------------

/** Extract token from request (cookie or Authorization header) */
export function extractToken(req: Request): string | null {
  // Cookie أولًا (المسار الطبيعي للمتصفح)
  const cookies = req.headers.cookie || "";
  const cookieMatch = cookies.match(new RegExp(`${COOKIE_NAME}=([^;]+)`));
  if (cookieMatch) {
    return decodeURIComponent(cookieMatch[1]);
  }

  // ثم Authorization header (لأدوات API أو عملاء بدون كوكيز)
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7);
  }

  return null;
}

/** Authenticate request and return user (null إن لم توجد جلسة صالحة) */
export async function authenticateRequest(req: Request): Promise<AuthorizedUser | null> {
  const token = extractToken(req);
  if (!token) return null;

  const decoded = await verifyToken(token);
  if (decoded?.type !== "session") return null;

  const { getUserById } = await import("../users/users.repository");
  const user = await getUserById(decoded.userId);
  if (!user || !user.isActive || user.sessionVersion !== decoded.sessionVersion) return null;

  const principal: AuthorizedUser = await loadUserAccess(user);
  if (user.role === "worker") {
    const db = await getDb();
    const [worker] = db ? await db.select({ id: workers.id }).from(workers).where(eq(workers.userId, user.id)).limit(1) : [];
    principal.workerId = worker?.id;
  }
  return principal;
}

// ---------------------------------------------------------------------------
// التسجيل والدخول
// ---------------------------------------------------------------------------

/** إنشاء مستخدم جديد (تُستدعى من إجراء محمي بصلاحية USERS_CREATE أو من seed) */
export async function registerUser(params: {
  email?: string;
  username: string;
  password: string;
  name: string;
  role?: User["role"];
}): Promise<User> {
  if (params.password.length < MIN_PASSWORD_LENGTH) throw new AuthError("BAD_REQUEST", PASSWORD_LENGTH_MESSAGE);
  const username = normalizeUsername(params.username);
  const email = params.email?.trim().toLowerCase() || null;
  if (!USERNAME_PATTERN.test(username)) throw new AuthError("BAD_REQUEST", USERNAME_MESSAGE);
  if (await getUserByLogin(username)) throw new AuthError("CONFLICT", "اسم الدخول مستخدم بالفعل");
  if (email && await getUserByEmail(email)) {
    throw new AuthError("CONFLICT", "يوجد مستخدم مسجّل بهذا البريد بالفعل");
  }

  const passwordHash = await hashPassword(params.password);
  // Account identity stays independent of editable usernames and email.
  const openId = "local_" + randomUUID();

  const inserted = await insertLocalUser({
    openId,
    email,
    username,
    name: params.name,
    passwordHash,
    loginMethod: "local",
    role: params.role ?? "worker",
  });

  if (!inserted) throw new AuthError("CONFLICT", "اسم الدخول أو البريد الإلكتروني مستخدم بالفعل");
  const user = await getUserByOpenId(openId);
  if (!user) {
    throw new Error("Failed to create user");
  }

  return user;
}

/** تسجيل الدخول باسم الدخول أو البريد الإلكتروني */
export async function loginUser(
  identifier: string,
  password: string
): Promise<{ user: User; sessionToken: string; expiresAt: number }> {
  const user = identifier.includes("@")
    ? await getUserByEmail(identifier)
    : await getUserByLogin(normalizeUsername(identifier));

  if (!user || !user.passwordHash) {
    // رسالة واحدة موحّدة — لا نكشف هل البريد موجود أم لا
    throw new AuthError("UNAUTHORIZED", "اسم الدخول أو كلمة المرور غير صحيحة");
  }

  const isValid = await comparePassword(password, user.passwordHash);
  if (!isValid) {
    throw new AuthError("UNAUTHORIZED", "اسم الدخول أو كلمة المرور غير صحيحة");
  }

  if (!user.isActive) {
    throw new AuthError("UNAUTHORIZED", "هذا الحساب معطّل — تواصل مع المسؤول");
  }

  const now = Date.now();
  const sessionToken = await createSessionToken(user.id, user.sessionVersion, now);

  // تحديث آخر تسجيل دخول (لا يفشل الدخول لو تعذّر)
  try {
    await upsertUser({ openId: user.openId, lastSignedIn: new Date() });
  } catch {}

  return { user, sessionToken, expiresAt: nextSessionDeadline(now) };
}

/** Refresh access token using refresh token */
export async function refreshAccessToken(refreshToken: string): Promise<string> {
  const decoded = await verifyToken(refreshToken);
  if (decoded?.type !== "refresh") {
    throw new AuthError("UNAUTHORIZED", "Invalid refresh token");
  }
  return createAccessToken(decoded.userId);
}

/** @deprecated للاختبارات القديمة فقط — استخدم loginUser */
export async function findUserByEmailLegacy(email: string) {
  const allUsers = await getAllUsers();
  return allUsers.find((u) => u.email === email);
}
