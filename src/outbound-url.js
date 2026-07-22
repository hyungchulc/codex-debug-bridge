import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_URL_LENGTH = 4096;

export async function fetchPublicUrl(
  value,
  {
    timeoutMs = 8000,
    maxBytes = 1024 * 1024,
    maxRedirects = 5,
    headers = {},
    lookupImpl = dns.lookup,
    transport = requestUrlOnce,
  } = {},
) {
  let current = parseHttpUrl(value);
  const visited = new Set();
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (visited.has(current.href)) throw new Error("outbound_url_redirect_loop");
    visited.add(current.href);
    const endpoint = await resolvePublicEndpoint(current, lookupImpl);
    const response = await transport({
      url: current,
      endpoint,
      timeoutMs,
      maxBytes,
      headers: { ...headers, "accept-encoding": "identity" },
    });
    const location = response.headers.get("location");
    if (!REDIRECT_STATUSES.has(response.status) || !location) return response;
    if (hop === maxRedirects) throw new Error("outbound_url_too_many_redirects");
    current = parseHttpUrl(new URL(location, current).href);
  }
  throw new Error("outbound_url_too_many_redirects");
}

export async function resolvePublicEndpoint(value, lookupImpl = dns.lookup) {
  const url = value instanceof URL ? value : parseHttpUrl(value);
  const hostname = stripIpv6Brackets(url.hostname).toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error("outbound_url_private_hostname");
  }
  const literalFamily = net.isIP(hostname);
  if (literalFamily) {
    if (!isPublicIpAddress(hostname)) throw new Error("outbound_url_private_address");
    return { address: hostname, family: literalFamily };
  }
  const results = await lookupImpl(hostname, { all: true, verbatim: true });
  const endpoints = Array.isArray(results) ? results : [results];
  if (!endpoints.length) throw new Error("outbound_url_dns_empty");
  if (endpoints.some((item) => !isPublicIpAddress(item?.address))) {
    throw new Error("outbound_url_resolves_private_address");
  }
  const endpoint = endpoints[0];
  return { address: endpoint.address, family: Number(endpoint.family) || net.isIP(endpoint.address) };
}

export function parseHttpUrl(value) {
  const text = String(value || "").trim();
  if (!text || text.length > MAX_URL_LENGTH) throw new Error("outbound_url_invalid");
  const url = new URL(text);
  if (!new Set(["http:", "https:"]).has(url.protocol)) {
    throw new Error("outbound_url_protocol_not_allowed");
  }
  if (!url.hostname || url.username || url.password) {
    throw new Error("outbound_url_credentials_not_allowed");
  }
  return url;
}

export function isPublicIpAddress(value) {
  const address = stripIpv6Brackets(String(value || "").split("%")[0]);
  const family = net.isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family !== 6) return false;
  const numeric = ipv6ToBigInt(address);
  if (numeric == null) return false;
  if (!inIpv6Prefix(numeric, ipv6ToBigInt("2000::"), 3)) return false;
  if (inIpv6Prefix(numeric, ipv6ToBigInt("2001::"), 23)) return false;
  if (inIpv6Prefix(numeric, ipv6ToBigInt("2001:db8::"), 32)) return false;
  if (inIpv6Prefix(numeric, ipv6ToBigInt("2002::"), 16)) return false;
  if (inIpv6Prefix(numeric, ipv6ToBigInt("3ffe::"), 16)) return false;
  return true;
}

export function requestUrlOnce({ url, endpoint, timeoutMs, maxBytes, headers }) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const request = client.request(
      url,
      {
        method: "GET",
        headers,
        lookup: (_hostname, options, callback) => {
          if (options?.all) callback(null, [endpoint]);
          else callback(null, endpoint.address, endpoint.family);
        },
        servername: url.hostname,
      },
      (response) => {
        const contentLength = Number(response.headers["content-length"] || 0);
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          response.destroy();
          reject(new Error("outbound_response_too_large"));
          return;
        }
        const chunks = [];
        let received = 0;
        let settled = false;
        const fail = (error) => {
          if (settled) return;
          settled = true;
          reject(error);
        };
        response.on("data", (chunk) => {
          received += chunk.length;
          if (received > maxBytes) {
            response.destroy();
            fail(new Error("outbound_response_too_large"));
            return;
          }
          chunks.push(chunk);
        });
        response.once("error", fail);
        response.once("end", () => {
          if (settled) return;
          settled = true;
          resolve({
            status: response.statusCode || 0,
            ok: (response.statusCode || 0) >= 200 && (response.statusCode || 0) < 300,
            headers: new Headers(response.headers),
            body: Buffer.concat(chunks),
            url: url.href,
          });
        });
      },
    );
    request.setTimeout(timeoutMs, () => request.destroy(new Error("outbound_request_timeout")));
    request.once("error", reject);
    request.end();
  });
}

function isPublicIpv4(value) {
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const numeric = parts.reduce((result, part) => (result << 8n) | BigInt(part), 0n);
  const blocked = [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ];
  return !blocked.some(([base, bits]) => inIpv4Prefix(numeric, ipv4ToBigInt(base), bits));
}

function ipv4ToBigInt(value) {
  return value.split(".").map(Number).reduce((result, part) => (result << 8n) | BigInt(part), 0n);
}

function inIpv4Prefix(value, base, bits) {
  const shift = 32n - BigInt(bits);
  return value >> shift === base >> shift;
}

function ipv6ToBigInt(value) {
  let text = String(value || "").toLowerCase();
  if (text.includes(".")) {
    const lastColon = text.lastIndexOf(":");
    const ipv4 = text.slice(lastColon + 1);
    if (!isSyntacticIpv4(ipv4)) return null;
    const numeric = ipv4ToBigInt(ipv4);
    text = `${text.slice(0, lastColon)}:${(numeric >> 16n).toString(16)}:${(numeric & 0xffffn).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.reduce((result, group) => (result << 16n) | BigInt(`0x${group}`), 0n);
}

function inIpv6Prefix(value, base, bits) {
  const shift = 128n - BigInt(bits);
  return value >> shift === base >> shift;
}

function isSyntacticIpv4(value) {
  return net.isIP(value) === 4;
}

function stripIpv6Brackets(value) {
  return String(value || "").replace(/^\[|\]$/g, "");
}
