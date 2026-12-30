// Run with node --import tsx scripts/isolated-qa.cjs. Never reads the application's database URL.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  net = require("node:net");
const { spawn, execFileSync } = require("node:child_process");
const mysql = require("mysql2/promise"),
  api = require("drizzle-kit/api");
const schema = require("../drizzle/schema.ts");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const exe =
  process.env.MYSQLD_PATH ||
  "C:/Program Files/MySQL/MySQL Server 8.4/bin/mysqld.exe";
async function main() {
  const host = "127.0.0.1";
  const probe = net.createServer();
  await new Promise((resolve, reject) =>
    probe.once("error", reject).listen(0, host, resolve),
  );
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wardia-qa-"));
  const args = ["--no-defaults", "--datadir=" + tmp, "--console"];
  let server, db;
  try {
    execFileSync(exe, [...args, "--initialize-insecure"], {
      windowsHide: true,
    });
    server = spawn(
      exe,
      [
        ...args,
        "--default-time-zone=+00:00",
        "--mysqlx=OFF",
        "--bind-address=" + host,
        "--port=" + port,
        "--skip-log-bin",
      ],
      { windowsHide: true, stdio: "ignore" },
    );
    for (let i = 0; i < 100 && server.exitCode === null; i++) {
      try {
        db = await mysql.createConnection({
          host,
          port,
          user: "root",
          connectTimeout: 500,
        });
        break;
      } catch {
        await wait(200);
      }
    }
    if (!db) throw Error("Local MySQL failed to start");
    const [[info]] = await db.query(
      "SELECT @@datadir AS dir, VERSION() AS version",
    );
    if (path.resolve(info.dir) !== path.resolve(tmp))
      throw Error("Unexpected server");
    const password = require("node:crypto").randomBytes(24).toString("hex");
    await db.query("ALTER USER 'root'@'localhost' IDENTIFIED BY ?", [password]);
    await db.query("CREATE DATABASE wardia_qa CHARACTER SET utf8mb4");
    await db.query("USE wardia_qa");
    const ddl = await api.generateMySQLMigration(
      await api.generateMySQLDrizzleJson({}),
      await api.generateMySQLDrizzleJson(schema),
    );
    for (const sql of ddl) await db.query(sql);
    console.log("Local MySQL", info.version, ddl.length, "schema statements");
    const env = {};
    for (const key of [
      "PATH",
      "SystemRoot",
      "TEMP",
      "TMP",
      "USERPROFILE",
      "LOCALAPPDATA",
      "APPDATA",
      "ComSpec",
      "HOME",
      "PATHEXT",
    ])
      if (process.env[key]) env[key] = process.env[key];
    Object.assign(env, {
      DOTENV_CONFIG_PATH: path.join(tmp, "no-env"),
      NODE_ENV: "test",
      JWT_SECRET: require("node:crypto").randomBytes(32).toString("hex"),
      DATABASE_URL:
        "mysql://root:" + password + "@127.0.0.1:" + port + "/wardia_qa",
      WA_TEMP_DB_TEST: "1",
      WARDIA_LOCAL_QA: "1",
    });
    execFileSync(
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--no-file-parallelism",
        "server/modules/auth/auth.local.integration.test.ts",
        "server/modules/attendance/attendance.test.ts",
        "server/modules/attendance/shift-punch-cache.integration.test.ts",
        ...(process.argv.includes("--workforce-only")
          ? []
          : [
              "server/modules/schedules/whatsapp-delivery-session.integration.test.ts",
            ]),
        "server/modules/overtime/malqa-db.test.ts",
        "server/modules/schedules/shift-corrections.integration.test.ts",
        "server/modules/schedules/shift-roster.integration.test.ts",
        "server/modules/schedules/shift-target.integration.test.ts",
        "server/modules/schedules/bulk-save.integration.test.ts",
        "server/modules/schedules/rest-swap.integration.test.ts",
        "server/modules/shifts/early-closure.integration.test.ts",
        "server/modules/policies/late-punches.integration.test.ts",
        "server/modules/workers/worker-photos.integration.test.ts",
        "server/modules/workers/inactivity.test.ts",
      ],
      { env, stdio: "inherit", windowsHide: true },
    );
  } finally {
    if (db) {
      try {
        if (
          server?.exitCode === null &&
          path.resolve(
            (await db.query("SELECT @@datadir AS dir"))[0][0].dir,
          ) === path.resolve(tmp)
        )
          await db.query("SHUTDOWN");
      } catch {}
      db.destroy();
    }
    if (server && server.exitCode === null) {
      await Promise.race([
        new Promise((r) => server.once("exit", r)),
        wait(5000),
      ]);
      if (server.exitCode === null) server.kill();
    }
    if (
      path.dirname(tmp) === os.tmpdir() &&
      path.basename(tmp).startsWith("wardia-qa-")
    )
      fs.rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 250,
      });
  }
}
main().catch((e) => {
  console.error(e.sqlMessage || e.message);
  process.exitCode = 1;
});
