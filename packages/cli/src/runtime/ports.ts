import net from "node:net";

export async function assertPortAvailable(host: string, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const server = net.createServer();

    server.once("error", reject);
    server.listen(port, host, () => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }).catch((error) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Port ${host}:${port} is not available: ${detail}`);
  });
}

export function buildBrowserUrl(bindHost: string, port: number): string {
  return `http://${formatBrowserHost(bindHost)}:${port}`;
}

function formatBrowserHost(bindHost: string): string {
  if (bindHost === "0.0.0.0" || bindHost === "::" || bindHost === "[::]") {
    return "127.0.0.1";
  }
  if (bindHost.startsWith("[") && bindHost.endsWith("]")) {
    return bindHost;
  }
  if (bindHost.includes(":")) {
    return `[${bindHost}]`;
  }
  return bindHost;
}
