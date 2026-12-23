// Makes Node reach the internet the way the rest of the computer does, and puts
// connection errors into plain words. Imported first, for its effect.
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';

// Node gives each address of a site only 250 ms, too short on some connections.
net.setDefaultAutoSelectFamilyAttemptTimeout?.(3000);

// Trust what the computer trusts. Security software and company networks add
// their own certificate there, which browsers accept and Node does not.
try {
  const system = tls.getCACertificates?.('system') ?? [];
  if (system.length && tls.setDefaultCACertificates) tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...system])]);
} catch (e) { console.error('Could not read this computer\'s certificates:', e.message); }

export const proxySet = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'].some((k) => process.env[k]);
export let proxyUsed = process.env.NODE_USE_ENV_PROXY === '1' || /--use-env-proxy/.test(`${process.env.NODE_OPTIONS} ${process.execArgv}`);
if (proxySet && !proxyUsed && http.setGlobalProxyFromEnv) {
  try { http.setGlobalProxyFromEnv(); proxyUsed = true; } catch (e) { console.error('Could not use the proxy setting:', e.message); }
}

// The innermost error code: fetch reports only "fetch failed" and hides the rest.
export function errorCode(e) {
  for (let x = e, depth = 0; x && depth < 6; x = x.cause ?? x.errors?.[0], depth++) {
    if (typeof x.code === 'string') return x.code;
    if (x.name === 'TimeoutError') return 'TIMEOUT';
  }
  return null;
}
const PROXY_HINT = ' This computer has a proxy setting that Node is not using: start with NODE_USE_ENV_PROXY=1 npm start (Node 22.21 or later).';
export function explain(e) {
  const code = errorCode(e), status = e?.status, hint = proxySet && !proxyUsed ? PROXY_HINT : '';
  if (status === 429) return 'The data source is limiting requests. It needs a few minutes of rest.';
  if (status === 401 || status === 403) return `The data source refused the request (${status}). It may block this network or VPN.`;
  if (!code) return e?.message ?? 'Unknown error';
  if (/CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS|ERR_SSL/.test(code)) return `A security program, VPN or company network is replacing website certificates, and Node does not trust it (${code}). ${process.platform === 'darwin' ? 'Start with npm run start:mac instead.' : `Start with NODE_EXTRA_CA_CERTS set to that program's certificate file, or update Node (this is ${process.version}).`}`;
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return `The app cannot look up website addresses (${code}). Check the internet connection, VPN or DNS. If it was started inside a coding tool, start it from a normal terminal.${hint}`;
  if (['ECONNREFUSED', 'EPERM', 'EACCES', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL'].includes(code)) return `The app is not being allowed onto the internet (${code}). Check the firewall or VPN. If it was started inside a coding tool, start it from a normal terminal.${hint}`;
  if (/TIMEOUT|ETIMEDOUT/.test(code)) return `The connection timed out (${code}). The network is slow, or a firewall is dropping it.${hint}`;
  if (/ECONNRESET|EPIPE|UND_ERR/.test(code)) return `The connection was cut off (${code}), often by a firewall or VPN.${hint}`;
  return `${e.message} (${code})`;
}
