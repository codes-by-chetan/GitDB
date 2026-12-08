import { BlockList, isIP } from 'node:net';
import {
  createDefaultRepoNetworkSecurity,
  ValidationError,
  type IpAllowRule,
  type IpRuleScope,
  type NetworkAclMode,
  type RepoNetworkSecurityFile,
} from '@gitdb/core';

export interface ParsedIpAddress {
  ip: string;
  family: 'ipv4' | 'ipv6';
}

export interface ParsedCidr {
  normalizedCidr: string;
  address: string;
  prefixLength: number;
  family: 'ipv4' | 'ipv6';
}

interface CompiledMatcher {
  blockList: BlockList;
  allowAllIpv4: boolean;
  allowAllIpv6: boolean;
}

export function normalizeIpAddress(raw: string | undefined): ParsedIpAddress | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;

  // Strip surrounding brackets `[2001:db8::1]` or `[2001:db8::1]:443`
  if (value.startsWith('[')) {
    const closeIdx = value.indexOf(']');
    if (closeIdx > 1) {
      value = value.slice(1, closeIdx);
    }
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(value)) {
    // Strip port from IPv4:port
    value = value.slice(0, value.lastIndexOf(':'));
  }

  // Strip IPv6 zone index (`%eth0`)
  const zoneIdx = value.indexOf('%');
  if (zoneIdx > 0) {
    value = value.slice(0, zoneIdx);
  }

  // Normalize IPv4-mapped IPv6 (`::ffff:127.0.0.1`) cleanly to IPv4
  if (value.toLowerCase().startsWith('::ffff:')) {
    const mapped = value.slice(7);
    if (isIP(mapped) === 4) {
      return { ip: mapped, family: 'ipv4' };
    }
  }

  const ver = isIP(value);
  if (ver === 4) {
    return { ip: value, family: 'ipv4' };
  }
  if (ver === 6) {
    return { ip: value.toLowerCase(), family: 'ipv6' };
  }
  return null;
}

export function parseAndValidateCidr(rawCidr: string): ParsedCidr {
  const trimmed = rawCidr.trim();
  if (!trimmed) {
    throw new ValidationError('CIDR or IP address cannot be empty.');
  }

  const slashIdx = trimmed.indexOf('/');
  const ipPart = slashIdx >= 0 ? trimmed.slice(0, slashIdx).trim() : trimmed;
  const prefixPart = slashIdx >= 0 ? trimmed.slice(slashIdx + 1).trim() : undefined;

  const parsedIp = normalizeIpAddress(ipPart);
  if (!parsedIp) {
    throw new ValidationError(`Invalid IP or CIDR notation: "${rawCidr}".`);
  }

  const maxPrefix = parsedIp.family === 'ipv4' ? 32 : 128;
  let prefixLength = maxPrefix;
  if (prefixPart !== undefined) {
    if (!/^\d+$/.test(prefixPart)) {
      throw new ValidationError(`Invalid CIDR prefix length in "${rawCidr}".`);
    }
    const parsedPrefix = Number(prefixPart);
    if (!Number.isInteger(parsedPrefix) || parsedPrefix < 0 || parsedPrefix > maxPrefix) {
      throw new ValidationError(
        `CIDR prefix "/${prefixPart}" out of bounds (0..${maxPrefix}) for ${parsedIp.family}.`
      );
    }
    prefixLength = parsedPrefix;
  }

  return {
    normalizedCidr: `${parsedIp.ip}/${prefixLength}`,
    address: parsedIp.ip,
    prefixLength,
    family: parsedIp.family,
  };
}

function addParsedCidrToMatcher(matcher: CompiledMatcher, cidr: ParsedCidr): void {
  if (cidr.prefixLength === 0) {
    if (cidr.family === 'ipv4') matcher.allowAllIpv4 = true;
    else matcher.allowAllIpv6 = true;
    return;
  }
  const maxPrefix = cidr.family === 'ipv4' ? 32 : 128;
  if (cidr.prefixLength === maxPrefix) {
    matcher.blockList.addAddress(cidr.address, cidr.family);
    return;
  }
  matcher.blockList.addSubnet(cidr.address, cidr.prefixLength, cidr.family);
}

function compileMatcher(cidrs: readonly string[]): CompiledMatcher {
  const matcher: CompiledMatcher = {
    blockList: new BlockList(),
    allowAllIpv4: false,
    allowAllIpv6: false,
  };
  for (const cidr of cidrs) {
    const parsed = parseAndValidateCidr(cidr);
    addParsedCidrToMatcher(matcher, parsed);
  }
  return matcher;
}

function matcherContains(matcher: CompiledMatcher, ip: ParsedIpAddress): boolean {
  if (ip.family === 'ipv4' && matcher.allowAllIpv4) return true;
  if (ip.family === 'ipv6' && matcher.allowAllIpv6) return true;
  return matcher.blockList.check(ip.ip, ip.family);
}

export function isRuleExpired(rule: IpAllowRule, nowMs: number): boolean {
  if (!rule.expiresAt) return false;
  const ts = Date.parse(rule.expiresAt);
  if (Number.isNaN(ts)) return false;
  return ts <= nowMs;
}

/**
 * Compiles `.gitdb/security-network.json` into high-speed `node:net` `BlockList` matchers
 * with IPv4-mapped IPv6 normalization, scope filtering, rule TTL expiration, and anti-spoof proxy checking.
 */
export class NetworkAclService {
  private policy: RepoNetworkSecurityFile = createDefaultRepoNetworkSecurity('allow-all');
  private readonly bypassDisabledByEnv: boolean;
  private trustedProxyMatcher: CompiledMatcher = {
    blockList: new BlockList(),
    allowAllIpv4: false,
    allowAllIpv6: false,
  };

  constructor(options: { bypassDisabledByEnv?: boolean | undefined } = {}) {
    this.bypassDisabledByEnv = Boolean(options.bypassDisabledByEnv);
  }

  public isBypassActive(): boolean {
    return this.bypassDisabledByEnv;
  }

  public hydrate(policy: RepoNetworkSecurityFile | null | undefined): RepoNetworkSecurityFile {
    const resolved = policy ?? createDefaultRepoNetworkSecurity('allow-all');
    const normalizedProxies = resolved.trustedProxyCidrs.map(
      (cidr) => parseAndValidateCidr(cidr).normalizedCidr
    );
    const normalizedRules: IpAllowRule[] = resolved.rules.map((r) => ({
      ...r,
      cidr: parseAndValidateCidr(r.cidr).normalizedCidr,
    }));

    const nextPolicy: RepoNetworkSecurityFile = {
      version: 1,
      mode: resolved.mode,
      trustedProxyCidrs: normalizedProxies,
      rules: normalizedRules,
    };

    this.trustedProxyMatcher = compileMatcher(nextPolicy.trustedProxyCidrs);
    this.policy = nextPolicy;
    return this.getPolicy();
  }

  public getPolicy(): RepoNetworkSecurityFile {
    return structuredClone(this.policy);
  }

  public getMode(): NetworkAclMode {
    return this.policy.mode;
  }

  /**
   * Resolves the real client IP without trusting `X-Forwarded-For` unless the direct socket
   * peer belongs to `trustedProxyCidrs`.
   */
  public resolveClientIp(
    socketRemoteAddress: string | undefined,
    xForwardedForHeader?: string | string[]
  ): ParsedIpAddress | null {
    const peer = normalizeIpAddress(socketRemoteAddress);
    if (!peer) return null;

    if (
      this.policy.trustedProxyCidrs.length === 0 ||
      !matcherContains(this.trustedProxyMatcher, peer)
    ) {
      return peer;
    }

    const headerRaw = Array.isArray(xForwardedForHeader)
      ? xForwardedForHeader.join(',')
      : xForwardedForHeader;
    if (!headerRaw) {
      return peer;
    }

    const hops = headerRaw
      .split(',')
      .map((s) => normalizeIpAddress(s))
      .filter((entry): entry is ParsedIpAddress => entry !== null);

    // Walk right-to-left: skip known trusted proxies until the first untrusted client hop.
    for (let i = hops.length - 1; i >= 0; i--) {
      const hop = hops[i]!;
      if (!matcherContains(this.trustedProxyMatcher, hop)) {
        return hop;
      }
    }

    return hops[0] ?? peer;
  }

  public evaluatePolicyAgainstIp(
    candidatePolicy: RepoNetworkSecurityFile,
    rawIp: string | undefined,
    surface: Exclude<IpRuleScope, 'all'>,
    nowMs = Date.now()
  ): { allowed: boolean; mode: NetworkAclMode; resolvedIp: string | null } {
    if (this.bypassDisabledByEnv) {
      const normalized = normalizeIpAddress(rawIp);
      return {
        allowed: true,
        mode: candidatePolicy.mode,
        resolvedIp: normalized?.ip ?? rawIp ?? null,
      };
    }

    if (candidatePolicy.mode === 'allow-all') {
      const normalized = normalizeIpAddress(rawIp);
      return {
        allowed: true,
        mode: 'allow-all',
        resolvedIp: normalized?.ip ?? rawIp ?? null,
      };
    }

    const normalized = normalizeIpAddress(rawIp);
    if (!normalized) {
      return { allowed: false, mode: 'allowlist', resolvedIp: null };
    }

    const matchingCidrs = candidatePolicy.rules
      .filter(
        (rule) =>
          rule.enabled &&
          !isRuleExpired(rule, nowMs) &&
          (rule.scope === 'all' || rule.scope === surface)
      )
      .map((rule) => rule.cidr);

    const matcher = compileMatcher(matchingCidrs);
    return {
      allowed: matcherContains(matcher, normalized),
      mode: 'allowlist',
      resolvedIp: normalized.ip,
    };
  }

  public isIpAllowed(
    rawIp: string | undefined,
    surface: Exclude<IpRuleScope, 'all'>,
    nowMs = Date.now()
  ): { allowed: boolean; mode: NetworkAclMode; resolvedIp: string | null } {
    return this.evaluatePolicyAgainstIp(this.policy, rawIp, surface, nowMs);
  }
}
