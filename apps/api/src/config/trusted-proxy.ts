import { BlockList, isIPv4, isIPv6 } from 'node:net';

/*
 * Who may tell the API the client's address and scheme (X-Forwarded-For,
 * X-Forwarded-Proto). Only the immediate peer, and only when it is on a
 * loopback or private address: that is the bundled web Nginx, which
 * overwrites X-Forwarded-For with the client address it established. Trusting
 * every hop (`trustProxy: true`) believed the left-most entry, which the
 * client writes itself, so it could escape per-address rate limits. Fastify
 * treats a bare hop count as "trust nothing", hence a function.
 */
const privateNetworks = new BlockList();
privateNetworks.addSubnet('127.0.0.0', 8, 'ipv4');
privateNetworks.addSubnet('10.0.0.0', 8, 'ipv4');
privateNetworks.addSubnet('172.16.0.0', 12, 'ipv4');
privateNetworks.addSubnet('192.168.0.0', 16, 'ipv4');
privateNetworks.addAddress('::1', 'ipv6');
privateNetworks.addSubnet('fc00::', 7, 'ipv6');

function isPrivateAddress(address: string): boolean {
  const plain = address.startsWith('::ffff:') ? address.slice(7) : address;
  if (isIPv4(plain)) return privateNetworks.check(plain, 'ipv4');
  if (isIPv6(plain)) return privateNetworks.check(plain, 'ipv6');
  return false;
}

export function trustImmediatePrivateProxy(
  address: string,
  hop: number,
): boolean {
  return hop === 0 && isPrivateAddress(address);
}
