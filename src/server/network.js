'use strict';

const os = require('os');

const VIRTUAL_ADAPTER_PATTERNS = [
  /vethernet/i,
  /\bwsl\b/i,
  /hyper-v/i,
  /vmware/i,
  /virtualbox/i,
  /vbox/i,
  /docker/i,
  /^br-/i,
  /^veth/i,
  /tailscale/i,
  /zerotier/i,
  /wireguard/i,
  /nordlynx/i,
  /openvpn/i,
  /tap-windows/i,
  /npcap/i,
  /bluetooth/i,
  /loopback/i,
  /teredo/i,
  /hamachi/i,
  /^tun\d/i,
  /^tap\d/i,
  /^utun/i,
  /^wg\d/i
];

const WIFI_ADAPTER_PATTERNS = [
  /wi-?fi/i,
  /wlan/i,
  /wireless/i,
  /local area connection\*\s*\d+/i, // Windows Mobile Hotspot
  /^en0$/i,
  /^wlp/i,
  /^wlx/i
];

const ETHERNET_ADAPTER_PATTERNS = [
  /ethernet/i,
  /^eth\d/i,
  /^enp/i,
  /^eno/i,
  /^ens/i
];

function isPrivateLanIpv4(ip) {
  if (!ip || typeof ip !== 'string') return false;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 192 && b === 168) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function isLinkLocalIpv4(ip) {
  return typeof ip === 'string' && ip.startsWith('169.254.');
}

function isVirtualAdapter(name) {
  return VIRTUAL_ADAPTER_PATTERNS.some((pattern) => pattern.test(name));
}

function classifyAndScoreInterface(name, address) {
  const virtual = isVirtualAdapter(name);
  const privateLan = isPrivateLanIpv4(address);
  const linkLocal = isLinkLocalIpv4(address);
  const isWifi = WIFI_ADAPTER_PATTERNS.some((pattern) => pattern.test(name));
  const isHotspot = /local area connection\*\s*\d+/i.test(name) || address.startsWith('192.168.137.');
  const isEthernet = ETHERNET_ADAPTER_PATTERNS.some((pattern) => pattern.test(name));

  let score = 0;

  if (privateLan) score += 50;
  if (linkLocal) score -= 40;
  if (virtual) score -= 70;

  if (isWifi) score += 45;
  else if (isEthernet) score += 30;
  else score += 15;

  if (address.startsWith('192.168.')) score += 15;
  else if (address.startsWith('10.')) score += 10;
  else if (address.startsWith('172.')) score += 5;

  if (isHotspot) score += 8;

  let kind = 'LAN';
  if (virtual) kind = 'Virtual';
  else if (isHotspot) kind = 'Hotspot';
  else if (isWifi) kind = 'Wi-Fi';
  else if (isEthernet) kind = 'Ethernet';

  return {
    name,
    address,
    kind,
    label: `${kind} • ${address} (${name})`,
    priority: score,
    isVirtual: virtual
  };
}

/**
 * Lists all external IPv4 network interfaces sorted by suitability for
 * direct high-speed LAN / Wi-Fi transfer with Apple devices.
 */
function listLanInterfaces(networkMap = os.networkInterfaces()) {
  const results = [];
  const seen = new Set();

  for (const [name, entries] of Object.entries(networkMap || {})) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const family = typeof entry.family === 'number' ? `IPv${entry.family}` : entry.family;
      if (family !== 'IPv4' || entry.internal || !entry.address) continue;
      if (seen.has(entry.address)) continue;
      seen.add(entry.address);
      results.push(classifyAndScoreInterface(name, entry.address));
    }
  }

  results.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
  return results;
}

function getPreferredInterface(networkMap) {
  const interfaces = listLanInterfaces(networkMap);
  if (interfaces.length > 0) {
    return interfaces[0];
  }
  return {
    name: 'localhost',
    address: '127.0.0.1',
    kind: 'Local',
    label: 'Localhost • 127.0.0.1',
    priority: -100,
    isVirtual: true
  };
}

function getDeviceDisplayName() {
  try {
    const host = os.hostname() || 'Windows PC';
    return host.replace(/\.local$/i, '');
  } catch {
    return 'Windows PC';
  }
}

module.exports = {
  isPrivateLanIpv4,
  isVirtualAdapter,
  classifyAndScoreInterface,
  listLanInterfaces,
  getPreferredInterface,
  getDeviceDisplayName
};
