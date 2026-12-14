// Production entry point behind Tailscale Serve. Never bind to a LAN interface:
// only the loopback proxy is trusted to supply the Tailscale identity header.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import app from "../dist/server/server.js";

const status = JSON.parse(execFileSync("tailscale", ["status", "--json"], {
  windowsHide: true, encoding: "utf8",
}));
const owner = status.User?.[status.Self?.UserID]?.LoginName;
const name = status.Self?.DNSName?.replace(/\.$/, "");
if (status.BackendState !== "Running" || !owner || !name || status.Self.Tags?.length)
  throw new Error("A running, user-owned Tailscale device is required.");

const host = name + ":3344";
const origin = "https://" + host;
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
  const h = req.headers;
  if (h.host !== host || h["tailscale-user-login"] !== owner ||
      (h.origin && h.origin !== origin) ||
      (req.method === "POST" && h.origin !== origin) ||
      !["GET", "HEAD", "POST"].includes(req.method)) {
    res.writeHead(403).end("Access denied");
    return;
  }
  try {
    const url = new URL(req.url, origin);
    if (url.origin !== origin) return res.writeHead(400).end();
    if (url.pathname.startsWith("/assets/")) {
      if (!/^\/assets\/[\w.$-]+\.(js|css)$/.test(url.pathname)) return res.writeHead(404).end();
      const data = await readFile(new URL("../dist/client" + url.pathname, import.meta.url));
      res.setHeader("Content-Type", url.pathname.endsWith(".css") ? "text/css" : "text/javascript");
      res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      res.end(data);
      return;
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(h)) {
      if (value && !/^(tailscale-|x-forwarded-|forwarded$|connection$|transfer-encoding$)/i.test(key))
        headers.set(key, String(value));
    }
    const request = new Request(url, {
      method: req.method, headers,
      ...(req.method === "POST" ? { body: Readable.toWeb(req), duplex: "half" } : {}),
    });
    const response = await app.fetch(request);
    response.headers.forEach((value, key) => {
      if (!["cache-control", "set-cookie"].includes(key)) res.setHeader(key, value);
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) res.setHeader("Set-Cookie", cookies);
    res.writeHead(response.status);
    if (response.body && req.method !== "HEAD") await pipeline(Readable.fromWeb(response.body), res);
    else res.end();
  } catch (error) {
    if (!res.headersSent) res.writeHead(error.code === "ENOENT" ? 404 : 500);
    res.end();
  }
});

server.listen(43344, "127.0.0.1", () => console.log("Ready for Tailscale Serve on " + origin));
