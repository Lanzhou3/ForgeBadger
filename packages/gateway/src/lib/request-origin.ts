import type { Request } from "express";

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * True only for a request made straight to the loopback listener. Anything
 * that arrived through a proxy carries a forwarding header and is treated as
 * remote, even though its socket peer is the local proxy — so a reverse proxy
 * in front of the Gateway never inherits local-operator privileges.
 */
export function isDirectLoopbackRequest(req: Request): boolean {
  if (req.headers.forwarded || req.headers["x-forwarded-for"] || req.headers["x-real-ip"]) {
    return false;
  }
  return LOOPBACK_ADDRESSES.has(req.socket.remoteAddress?.toLowerCase() ?? "");
}

const LOOPBACK_HTTP_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

export function localConsoleOrigin(host = "127.0.0.1", port = 18333): string {
  const hostname = host.toLowerCase() === "::1" ? "[::1]" : host.toLowerCase();
  if (!LOOPBACK_HTTP_HOSTS.includes(hostname)) {
    throw new Error("Local single-user mode requires a loopback FORGEBADGER_WEB_HOST");
  }
  return new URL(`http://${hostname}:${port}`).origin;
}

/** Passwordless auth accepts browser requests only from the launched console. */
export function isLocalBootstrapRequest(req: Request, webOrigin: string): boolean {
  const port = req.socket.localPort;
  const host = req.headers.host?.toLowerCase();
  if (!isDirectLoopbackRequest(req) || !port || !LOOPBACK_HTTP_HOSTS.some(
    hostname => host === `${hostname}:${port}` || (port === 80 && host === hostname)
  )) return false;

  if (req.headers.origin !== undefined) return req.headers.origin === webOrigin;
  // Browsers supply fetch metadata even when a navigation omits Origin.
  // CLI clients have neither a referring page nor a browser fetch context.
  return req.headers["sec-fetch-site"] === undefined && req.headers.referer === undefined;
}
