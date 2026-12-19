import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
]) {
  blocked.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
]) {
  blocked.addSubnet(address, prefix, "ipv6");
}

export function isPrivateAddress(address) {
  const family = net.isIP(address);
  return family === 0 || blocked.check(address, family === 6 ? "ipv6" : "ipv4");
}

/**
 * Validate a webhook URL: http(s), no credentials. Private addresses are refused at connect
 * time unless the host is listed in `allowedHosts`.
 */
export function checkOutboundUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return "not a valid URL";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "only http and https URLs are allowed";
  if (url.username || url.password) return "URLs can't contain credentials";
  return null;
}

/**
 * The address check happens in the socket's DNS lookup, so the IP that is checked is the IP
 * that is connected to. Redirects are not followed.
 */
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const bad = addresses.find((a) => isPrivateAddress(a.address));
    if (bad) return callback(new Error(`refusing to connect to private address ${bad.address}`));
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

/** POST `body` and resolve with the status code. */
export function postJson(value, body, headers, { allowedHosts = [], timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const problem = checkOutboundUrl(value);
    if (problem) return reject(new Error(problem));
    const url = new URL(value);
    const allowPrivate = allowedHosts.includes(url.host);
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (!allowPrivate && net.isIP(literal) && isPrivateAddress(literal)) {
      return reject(new Error(`refusing to connect to private address ${literal}`));
    }

    const request = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
        lookup: allowPrivate ? undefined : safeLookup,
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    request.on("timeout", () => request.destroy(new Error("timed out")));
    request.on("error", reject);
    request.end(body);
  });
}
