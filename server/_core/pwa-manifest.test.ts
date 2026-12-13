import express from "express";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { serveAppManifest } from "./pwa-manifest";

const app = express();
app.get("/manifest.webmanifest", serveAppManifest);
const server = app.listen(0, "127.0.0.1");
beforeAll(async () => {
  if (!server.listening) await once(server, "listening");
});
afterAll(() => {
  server.close();
});

function getManifest(host: string) {
  return new Promise<string>((resolve, reject) => {
    const port = (server.address() as AddressInfo).port;
    const req = request(
      { hostname: "127.0.0.1", port, path: "/manifest.webmanifest", headers: { host } },
      (res) => {
        if (!res.headers["content-type"]?.startsWith("application/manifest+json")) {
          res.resume();
          reject(new Error("Expected a web manifest"));
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve(body));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

it.each(["https://wardia.example", "http://localhost:3000"])(
  "identifies the same web app on %s",
  async (origin) => {
    const manifest = JSON.parse(await getManifest(new URL(origin).host));
    expect(manifest).toMatchObject({ start_url: "/", scope: "/", display: "standalone" });
    expect(manifest.related_applications).toEqual([
      {
        platform: "webapp",
        url: "/manifest.webmanifest",
        id: new URL(manifest.id, origin).href,
      },
    ]);
  },
);

it("ships real install, maskable and Apple icons in the declared sizes", async () => {
  const manifest = JSON.parse(await getManifest("localhost:3000"));
  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ purpose: "any", sizes: "192x192" }),
      expect.objectContaining({ purpose: "any", sizes: "512x512" }),
      expect.objectContaining({ purpose: "maskable", sizes: "512x512" }),
    ]),
  );
  for (const icon of [...manifest.icons, { src: "/apple-touch-icon.png", sizes: "180x180" }]) {
    const bytes = readFileSync(path.join(process.cwd(), "client/public", icon.src));
    expect(bytes.toString("ascii", 1, 4)).toBe("PNG");
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)].join("x")).toBe(icon.sizes);
  }
});
