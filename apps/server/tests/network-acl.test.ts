import { ValidationError } from '@gitdb/core';
import { describe, expect, it } from 'vitest';
import {
  NetworkAclService,
  normalizeIpAddress,
  parseAndValidateCidr,
} from '../src/auth/network-acl.js';

describe('NetworkAclService CIDR matching, normalization & anti-spoof resolution (TASK-106)', () => {
  it('validates and normalizes IPv4, IPv6, ::ffff mapped addresses, and rejects invalid CIDRs', () => {
    expect(normalizeIpAddress('::ffff:127.0.0.1')).toEqual({ ip: '127.0.0.1', family: 'ipv4' });
    expect(normalizeIpAddress('[2001:db8::1]:8443')).toEqual({ ip: '2001:db8::1', family: 'ipv6' });
    expect(parseAndValidateCidr('10.20.30.40')).toEqual({
      normalizedCidr: '10.20.30.40/32',
      address: '10.20.30.40',
      prefixLength: 32,
      family: 'ipv4',
    });
    expect(parseAndValidateCidr('2001:db8::/64')).toEqual({
      normalizedCidr: '2001:db8::/64',
      address: '2001:db8::',
      prefixLength: 64,
      family: 'ipv6',
    });

    expect(() => parseAndValidateCidr('10.0.0.1/33')).toThrow(ValidationError);
    expect(() => parseAndValidateCidr('::1/129')).toThrow(ValidationError);
    expect(() => parseAndValidateCidr('not-an-ip')).toThrow(ValidationError);
  });

  it('enforces scope isolation, TTL expiration, enabled flags, and trustedProxyCidrs walking', () => {
    const acl = new NetworkAclService();
    const now = Date.parse('2026-12-08T12:00:00.000Z');
    acl.hydrate({
      version: 1,
      mode: 'allowlist',
      trustedProxyCidrs: ['10.0.0.0/8'],
      rules: [
        {
          id: 'r1',
          cidr: '192.168.1.0/24',
          scope: 'data-api',
          enabled: true,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'r2',
          cidr: '2001:db8:cafe::/48',
          scope: 'admin-ui',
          enabled: true,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'r3',
          cidr: '203.0.113.5/32',
          scope: 'all',
          enabled: true,
          expiresAt: '2026-12-08T11:59:59.000Z', // expired!
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'r4',
          cidr: '198.51.100.0/24',
          scope: 'all',
          enabled: false,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    });

    // Data API vs Admin UI scope separation
    expect(acl.isIpAllowed('192.168.1.44', 'data-api', now).allowed).toBe(true);
    expect(acl.isIpAllowed('192.168.1.44', 'admin-ui', now).allowed).toBe(false);
    expect(acl.isIpAllowed('2001:db8:cafe::99', 'admin-ui', now).allowed).toBe(true);
    expect(acl.isIpAllowed('2001:db8:cafe::99', 'data-api', now).allowed).toBe(false);

    // Expired TTL and disabled rules excluded
    expect(acl.isIpAllowed('203.0.113.5', 'data-api', now).allowed).toBe(false);
    expect(acl.isIpAllowed('198.51.100.12', 'data-api', now).allowed).toBe(false);

    // Spoofed X-Forwarded-For from untrusted socket is ignored
    expect(acl.resolveClientIp('203.0.113.9', '192.168.1.44')?.ip).toBe('203.0.113.9');

    // Trusted proxy resolves right-to-left first untrusted hop
    expect(acl.resolveClientIp('10.2.3.4', '9.9.9.9, 192.168.1.44, 10.9.9.9')?.ip).toBe(
      '192.168.1.44'
    );
  });
});
