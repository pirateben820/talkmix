'use strict';
// Which of this PC's network addresses the phone remote listens on.
// Pure functions (no sockets, nothing read from the PC), so test/phone-test.js can try them
// with made-up interface lists. server.js hands in os.networkInterfaces().

const isV4 = a => { const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(a)); return !!m && !m.slice(1).some(x => +x > 255); };
// 10.x, 172.16-31.x and 192.168.x: the ranges a home router gives out. Nothing else is ever
// used, so the phone remote can never listen on an address that is reachable from the internet.
function isPrivateV4(a) {
  if (!isV4(a)) return false;
  const [p, q] = String(a).split('.').map(Number);
  return p === 10 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168);
}

// Words in the names that programs give to the networks they make.
const MADE_BY_A_PROGRAM = new RegExp([
  // virtual machines, and what Windows itself adds
  'vethernet', 'virtual', 'vmware', 'vbox', 'hyper-v', 'wsl', 'docker', 'npcap', 'loopback', 'bluetooth',
  // VPNs and mesh networks
  'hamachi', 'mullvad', 'nebula', 'netbird', 'nordlynx', 'openvpn', 'tailscale', 'twingate', 'vpn', 'warp', 'windscribe', 'wintun', 'wireguard', 'zerotier',
  // the plain names of tunnel adapters
  '\\btap\\b', '\\btun\\d*\\b', '^tun', '^tap', '^utun',
].join('|'), 'i');

// How likely an interface is the home network, by its name: 3 Wi-Fi, 2 Ethernet, 1 unknown,
// 0 something made by a program (a VPN or mesh such as "meshvpn0", a virtual machine switch
// such as "vEthernet (WSL)", Bluetooth). The made-by-a-program test comes first because
// "vEthernet" also contains "Ethernet".
// A 0 is never chosen by TalkMix itself: such a network reaches other people's PCs, not the
// phone in the same home. It is listed, so it can still be picked by hand under "Network".
// The name is all there is to go by. A VPN whose adapter has a plain name ("Ethernet 2", or a
// name its user typed) is not recognised and counts as 1 or 2. The README says so.
function rank(name) {
  if (MADE_BY_A_PROGRAM.test(name)) return 0;
  if (/wi-?fi|wlan|wireless|^wl/i.test(name)) return 3;
  if (/ethernet|^eth\d|^en\d|\blan\b/i.test(name)) return 2;
  return 1;
}
// among equals: 192.168.x before 10.x before 172.x (what home routers use, most common first)
const rangeOrder = a => a.startsWith('192.168.') ? 0 : a.startsWith('10.') ? 1 : 2;

// "192.168.1.100" with 24 leading bits -> "192.168.1.0/24": the name of the network an address is on
function subnetOf(address, entry) {
  let bits = 24;                // what home routers hand out, when the PC does not say
  const c = /\/(\d{1,2})$/.exec(String((entry && entry.cidr) || ''));
  if (c && +c[1] <= 32) bits = +c[1];
  else if (entry && isV4(entry.netmask)) bits = entry.netmask.split('.').reduce((n, x) => n + (+x).toString(2).replace(/0/g, '').length, 0);
  const n = address.split('.').reduce((v, x) => v * 256 + +x, 0);
  const net = bits ? Math.floor(n / 2 ** (32 - bits)) * 2 ** (32 - bits) : 0;
  return [net / 2 ** 24 | 0, (net / 65536) % 256 | 0, (net / 256) % 256 | 0, net % 256].join('.') + '/' + bits;
}

// every usable address, best first, with what is known about it
function scan(ifaces) {
  const out = [];
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const a of Array.isArray(list) ? list : []) {
      const v4 = a && (a.family === 'IPv4' || a.family === 4);
      if (!v4 || a.internal || !isPrivateV4(a.address) || out.some(x => x.addr === a.address)) continue;
      out.push({ addr: a.address, name: String(name), rank: rank(String(name)), subnet: subnetOf(a.address, a) });
    }
  }
  const key = x => [3 - x.rank, rangeOrder(x.addr)];
  return out.map((x, i) => ({ x, i, k: key(x) })).sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.i - b.i).map(o => o.x);
}
const shown = list => list.map(x => ({ addr: x.addr, name: x.name }));

// ifaces: the shape of os.networkInterfaces(). Returns every usable address, best first,
// as [{ addr, name }] where name is the interface's name ("Wi-Fi").
const listAddrs = ifaces => shown(scan(ifaces));

const NOT_HOME = 'This PC is not on a home network.';
const AWAY = 'This PC is on a different network. Switch the phone remote on again to use it here.';

// The free choice, made at the moment the user uses the switch or picks under "Network".
// saved: the address chosen by hand in the window, or '' for automatic. A saved address that
// this PC no longer has (another Wi-Fi, a new address from the router) falls back to automatic,
// and automatic never takes a network made by a program (see rank).
// Returns { addr, addrs, err }; addr is '' when there is nothing to listen on, and err then says why.
function pickAddr(ifaces, saved) {
  const all = scan(ifaces);
  const mine = (saved && all.find(x => x.addr === saved)) || all.find(x => x.rank > 0);
  return { addr: mine ? mine.addr : '', addrs: shown(all), err: mine ? '' : NOT_HOME };
}

// The network an address of this PC is on, as { name, subnet } ("Wi-Fi", "192.168.1.0/24"),
// or null. server.js keeps it next to the switch: it is the network the user switched the
// phone remote on for.
function netOf(ifaces, addr) {
  const x = scan(ifaces).find(y => y.addr === addr);
  return x ? { name: x.name, subnet: x.subnet } : null;
}

// The choice at every later moment (TalkMix starts, Wi-Fi comes and goes, the PC is taken
// somewhere else): only an address on the remembered network counts. On a network with another
// interface name or another range the phone remote stays shut until the user uses the switch
// again, so it does not move onto a VPN or onto a Wi-Fi with other addresses by itself.
// Known limit: a network is known only by those two things. Another Wi-Fi with the same range
// (many routers hand out 192.168.1.x) looks the same, and the phone remote starts there too.
// The README and SECURITY.md say so. net: what netOf gave, or null (never switched on here).
function pickOnNet(ifaces, saved, net) {
  const all = scan(ifaces);
  const here = net ? all.filter(x => x.name === net.name && x.subnet === net.subnet) : [];
  const mine = (saved && here.find(x => x.addr === saved)) || here[0];
  if (mine) return { addr: mine.addr, addrs: shown(all), err: '' };
  return { addr: '', addrs: shown(all), err: all.some(x => x.rank > 0) ? AWAY : NOT_HOME };
}

// The address the phone server is told to use from outside (TALKMIX_PHONE_HOST), if any.
// '' = none was given: choose from the PC's networks. null = one was given that TalkMix must
// never listen on (anything but this PC itself or a home-network address).
// A copy started for a test (noWindow) that names none gets 127.0.0.1: a test can then never
// open a port on the network by accident, which would also make Windows ask about the firewall.
function fixedHost(env, noWindow) {
  if (!env) return noWindow ? '127.0.0.1' : '';
  return env === '127.0.0.1' || isPrivateV4(env) ? env : null;
}

module.exports = { isPrivateV4, listAddrs, pickAddr, pickOnNet, netOf, fixedHost, NOT_HOME, AWAY };
