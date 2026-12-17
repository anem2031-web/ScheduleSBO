import { readFileSync } from "node:fs";
import { config } from "dotenv";
import mysql, { type RowDataPacket } from "mysql2/promise";
import { importRequest, photoPlan, type Card, type Stored } from "./worker-photo-plan";

async function main() {
  const raw = readFileSync(0, "utf8").replace(/^\uFEFF/, "");
  const request = importRequest.parse(JSON.parse(raw));
  config({ quiet: true });
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (url.protocol !== "mysql:" || url.pathname !== "/SBO") throw Error("Database mismatch");
  const db = await mysql.createConnection({
    host: url.hostname, port: Number(url.port || 4000), database: "SBO",
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    ssl: { minVersion: "TLSv1.2", rejectUnauthorized: true }, connectTimeout: 12000,
  });
  async function readPlan(lock = false) {
    const suffix = lock ? " FOR UPDATE" : "";
    const [cards] = await db.query<(Card & RowDataPacket)[]>(
      "SELECT w.id AS workerId,w.employeeId,w.fingerprintId,w.isActive,w.status," +
      "l.id AS linkId,l.device_user_id AS devicePin,l.display_name AS deviceName " +
      "FROM workers w LEFT JOIN worker_biometric_links l ON l.active_worker_id=w.id" + suffix);
    const [tables] = await db.query<RowDataPacket[]>(
      "SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='worker_profile_photos'");
    const existing = tables.length ? (await db.query<(Stored & RowDataPacket)[]>(
      "SELECT worker_id AS workerId,employee_id AS employeeId,source_pin AS pin," +
      "source_link_id AS linkId,source_sha256 AS sha FROM worker_profile_photos" + suffix))[0] : [];
    return photoPlan(request, cards, existing);
  }
  try {
    const plan = await readPlan();
    const counts = {
      matchedByLink: plan.inserts.filter(row => row.linkId !== null).length,
      confirmedManually: plan.inserts.filter(row => row.linkId === null).length,
      unchanged: plan.unchanged, skippedPins: plan.skipped,
    };
    if (!request.apply) {
      console.log(JSON.stringify({ dryRun: true, ...counts, plan: plan.digest }));
      return;
    }
    if (!plan.inserts.length || request.apply !== plan.digest) throw Error("Review dry run");
    await db.query(readFileSync(new URL("../drizzle/0020_worker_profile_photos.sql", import.meta.url), "utf8"));
    await db.beginTransaction();
    try {
      const locked = await readPlan(true);
      if (locked.digest !== request.apply) throw Error("Plan changed");
      const values = locked.inserts.map(row =>
        [row.workerId, row.employeeId, row.pin, row.linkId, row.sha, row.jpeg]);
      const [result] = await db.query<mysql.ResultSetHeader>(
        "INSERT INTO worker_profile_photos " +
        "(worker_id,employee_id,source_pin,source_link_id,source_sha256,jpeg_base64) VALUES ?", [values]);
      const [rows] = await db.query<RowDataPacket[]>(
        "SELECT worker_id,employee_id,source_pin,source_link_id,source_sha256,jpeg_base64 " +
        "FROM worker_profile_photos WHERE worker_id IN (?)", [locked.inserts.map(row => row.workerId)]);
      if (result.affectedRows !== values.length || rows.length !== values.length ||
        !locked.inserts.every(item => rows.some(row =>
          row.worker_id === item.workerId && row.employee_id === item.employeeId &&
          row.source_pin === item.pin && row.source_link_id === item.linkId &&
          row.source_sha256 === item.sha && row.jpeg_base64 === item.jpeg))) {
        throw Error("Verification failed");
      }
      await db.commit();
      console.log(JSON.stringify({ insertedAndVerified: rows.length, ...counts }));
    } catch (error) {
      await db.rollback();
      throw error;
    }
  } finally {
    await db.end();
  }
}

main().catch(error => {
  // Driver errors can include SQL and the image payload. Never print the raw error.
  const code = String(error?.code ?? error?.name ?? "");
  console.error("Import stopped.", /^[a-zA-Z0-9_]+$/.test(code) ? code : "Invalid input");
  process.exitCode = 1;
});
