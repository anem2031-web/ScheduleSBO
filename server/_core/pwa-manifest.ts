import type { RequestHandler } from "express";

// Desktop app detection matches the absolute manifest ID, including the host and port.
// Use the public HTTPS origin even when Railway terminates TLS upstream.
export const serveAppManifest: RequestHandler = (req, res) => {
  const host = req.get("host");
  if (!host || !/^(?:[a-z0-9.-]+|\[::1\])(?::\d{1,5})?$/i.test(host)) {
    res.sendStatus(400);
    return;
  }
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
  const protocol = local ? req.protocol : "https";
  const id = `${protocol}://${host.toLowerCase()}/`;
  res
    .set("Cache-Control", "no-cache")
    .type("application/manifest+json")
    .json({
      id: "/",
      name: "وَرْدِيَة | SAM",
      short_name: "وَرْدِيَة",
      description: "نظام إدارة الدوام والحضور",
      lang: "ar",
      dir: "rtl",
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: "#f1f1ec",
      theme_color: "#f9da6a",
      icons: [
        { src: "/wardia-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
        { src: "/wardia-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
        { src: "/wardia-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
      prefer_related_applications: false,
      related_applications: [{ platform: "webapp", id, url: "/manifest.webmanifest" }],
    });
};
