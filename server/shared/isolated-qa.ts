import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import * as s from "../../drizzle/schema";

export function localOptions() {
  const d = new URL(process.env.DATABASE_URL ?? "mysql://missing");
  if (
    process.env.WARDIA_LOCAL_QA !== "1" ||
    d.protocol !== "mysql:" ||
    d.hostname !== "127.0.0.1" ||
    d.pathname !== "/wardia_qa" ||
    !d.port
  )
    throw Error("Use scripts/isolated-qa.cjs only");
  return {
    host: d.hostname,
    port: Number(d.port),
    user: d.username,
    password: d.password,
    database: "wardia_qa",
    timezone: "Z",
  };
}
export async function fixtureDb() {
  const pool = mysql.createPool(localOptions());
  const db = drizzle({ client: pool });
  return { db, pool };
}
export async function seed(
  db: Awaited<ReturnType<typeof fixtureDb>>["db"],
  base: number,
  count: number,
  day: string,
) {
  const start = new Date(day);
  await db
    .insert(s.users)
    .values({ id: base, openId: "qa" + base, role: "supervisor" });
  await db
    .insert(s.branches)
    .values({
      id: base,
      code: "QA" + base,
      nameAr: base === 100 ? "الملقا" : "تجريبي",
    });
  await db
    .insert(s.workers)
    .values(
      Array.from({ length: count }, (_, i) => ({
        id: base + i,
        employeeId: "QA" + (base + i),
        nameAr: "عامل تجريبي " + i,
        jobTitleId: 1,
        departmentId: 1,
      })),
    );
  await db
    .insert(s.schedulePeriods)
    .values({
      id: base,
      name: "QA",
      startDate: start,
      endDate: new Date(+start + 6 * 86400000),
      createdBy: base,
    });
  await db
    .insert(s.shiftTemplates)
    .values({
      id: base,
      code: "QA" + base,
      nameAr: "اختبار",
      nameEn: "Fixture",
      startTime: "09:00",
      endTime: "18:00",
      durationMinutes: 540,
      createdBy: base,
    });
  return {
    periodId: base,
    shiftTemplateId: base,
    supervisorId: base,
    costCenterId: base,
    createdBy: base,
    status: "confirmed" as const,
    breakMinutes: 0,
  };
}
