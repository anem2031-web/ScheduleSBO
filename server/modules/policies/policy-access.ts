import { TRPCError } from "@trpc/server";
import { hasPermission, type AuthorizedUser } from "../../shared/rbac";

export type PolicyActor = Pick<AuthorizedUser, "id" | "role" | "permissions" | "accessScope" | "workerId">;

export function canReadPolicies(actor: PolicyActor) {
  return ["admin", "hr_admin", "supervisor", "modifier"].includes(actor.role)
    && ["schedule:read", "settings:read", "attendance:read", "attendance:approve"].some((permission) => hasPermission(actor, permission));
}
export function requirePolicyRead(actor: PolicyActor) {
  if (!canReadPolicies(actor)) throw new TRPCError({ code: "FORBIDDEN", message: "ليس لديك صلاحية عرض مركز السياسات والمراجعات" });
}
export function canManagePolicies(actor: PolicyActor) {
  return canReadPolicies(actor) && (actor.role === "admin" || (actor.role === "hr_admin" && actor.accessScope == null)) && hasPermission(actor, "workers:update");
}
export function requirePolicyManagement(actor: PolicyActor) {
  if (!canManagePolicies(actor)) throw new TRPCError({ code: "FORBIDDEN", message: "إدارة السياسات العامة للشؤون الإدارية المخولة على مستوى البرنامج فقط" });
}
export function canResolvePolicies(actor: PolicyActor) {
  return ["admin", "hr_admin"].includes(actor.role) && hasPermission(actor, "attendance:approve");
}
export function requirePolicyResolution(actor: PolicyActor) {
  if (!canResolvePolicies(actor)) throw new TRPCError({ code: "FORBIDDEN", message: "معالجة الحالات وتصحيح أوقاتها للشؤون الإدارية فقط" });
}
export function canExplainPolicies(actor: PolicyActor) {
  return actor.role === "supervisor" && ["schedule:read", "attendance:read"].some((permission) => hasPermission(actor, permission));
}
export function requirePolicyExplanation(actor: PolicyActor) {
  if (!canExplainPolicies(actor)) throw new TRPCError({ code: "FORBIDDEN", message: "تفسير الحالة للمشرف المسؤول عن العامل فقط" });
}
