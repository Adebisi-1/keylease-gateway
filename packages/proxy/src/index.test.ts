import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INCOMING_REQUEST_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_KEEP_ALIVE_TIMEOUT_MS,
  MAX_CACHE_TTL_MS,
  MAX_QUOTA_BATCH,
  MAX_QUOTA_FLUSH_MS,
  ProxyConfigError,
  assertValidContractId,
  resolveConfig,
  startProxy,
} from './index.js';

const base = { KEYLEASE_UPSTREAM_URL: 'https://api.example.com' } as const;

describe('resolveConfig KEYLEASE_CACHE_TTL_MS bounds', () => {
  it('defaults to 30 seconds', () => {
    expect(resolveConfig(base).cacheTtlMs).toBe(30_000);
  });

  it('accepts the documented upper bound', () => {
    expect(
      resolveConfig({ ...base, KEYLEASE_CACHE_TTL_MS: String(MAX_CACHE_TTL_MS) }).cacheTtlMs,
    ).toBe(MAX_CACHE_TTL_MS);
  });

  it('rejects zero, negative, non-numeric, fractional and over-limit values', () => {
    for (const bad of ['0', '-1', 'soon', '12.5', String(MAX_CACHE_TTL_MS + 1)]) {
      expect(() => resolveConfig({ ...base, KEYLEASE_CACHE_TTL_MS: bad })).toThrow(
        ProxyConfigError,
      );
    }
    expect(() => resolveConfig({ ...base, KEYLEASE_CACHE_TTL_MS: '30000000' })).toThrow(
      /KEYLEASE_CACHE_TTL_MS/,
    );
  });
});

describe('resolveConfig quota bounds', () => {
  it('uses the same bounded helper for the flush interval and batch size', () => {
    expect(resolveConfig(base).quotaBatch).toBe(50);
    expect(resolveConfig(base).quotaFlushMs).toBe(10_000);
    expect(
      resolveConfig({
        ...base,
        KEYLEASE_QUOTA_BATCH: String(MAX_QUOTA_BATCH),
        KEYLEASE_QUOTA_FLUSH_MS: String(MAX_QUOTA_FLUSH_MS),
      }),
    ).toMatchObject({ quotaBatch: MAX_QUOTA_BATCH, quotaFlushMs: MAX_QUOTA_FLUSH_MS });
  });

  it('rejects out-of-range quota settings', () => {
    for (const [name, value] of [
      ['KEYLEASE_QUOTA_BATCH', '0'],
      ['KEYLEASE_QUOTA_BATCH', '-5'],
      ['KEYLEASE_QUOTA_BATCH', 'many'],
      ['KEYLEASE_QUOTA_BATCH', String(MAX_QUOTA_BATCH + 1)],
      ['KEYLEASE_QUOTA_FLUSH_MS', '0'],
      ['KEYLEASE_QUOTA_FLUSH_MS', '-5'],
      ['KEYLEASE_QUOTA_FLUSH_MS', 'soon'],
      ['KEYLEASE_QUOTA_FLUSH_MS', String(MAX_QUOTA_FLUSH_MS + 1)],
    ] as const) {
      expect(() => resolveConfig({ ...base, [name]: value })).toThrow(ProxyConfigError);
    }
  });
});

describe('resolveConfig inbound timeouts', () => {
  it('defaults keep-alive and request timeouts', () => {
    const config = resolveConfig(base);
    expect(config.keepAliveTimeoutMs).toBe(DEFAULT_KEEP_ALIVE_TIMEOUT_MS);
    expect(config.requestTimeoutMs).toBe(DEFAULT_REQUEST_TIMEOUT_MS);
    expect(config.incomingRequestTimeoutMs).toBe(DEFAULT_INCOMING_REQUEST_TIMEOUT_MS);
  });

  it('parses positive timeout values', () => {
    const config = resolveConfig({
      ...base,
      KEYLEASE_KEEP_ALIVE_TIMEOUT_MS: '15000',
      KEYLEASE_REQUEST_TIMEOUT_MS: '2500',
    });
    expect(config.keepAliveTimeoutMs).toBe(15_000);
    expect(config.incomingRequestTimeoutMs).toBe(2_500);
  });

  it('rejects zero, negative and non-numeric timeouts', () => {
    for (const bad of ['0', '-100', 'later', '1.5']) {
      expect(() =>
        resolveConfig({ ...base, KEYLEASE_KEEP_ALIVE_TIMEOUT_MS: bad }),
      ).toThrow(ProxyConfigError);
      expect(() => resolveConfig({ ...base, KEYLEASE_REQUEST_TIMEOUT_MS: bad })).toThrow(
        ProxyConfigError,
      );
    }
  });
});

describe('resolveConfig CORS allowlists', () => {
  it('defaults to any origin with a conservative header allowlist', () => {
    const { cors } = resolveConfig(base);
    expect(cors.allowedOrigins).toEqual(['*']);
    expect(cors.allowedHeaders).toEqual(['authorization', 'content-type', 'x-request-id']);
    expect(cors.allowedMethods).toContain('OPTIONS');
    expect(cors.allowCredentials).toBe(false);
    expect(cors.maxAgeSeconds).toBe(600);
  });

  it('normalises explicit origins and lowercases header names', () => {
    const { cors } = resolveConfig({
      ...base,
      KEYLEASE_CORS_ALLOWED_ORIGINS: 'https://app.example.com/, https://admin.example.com',
      KEYLEASE_CORS_ALLOWED_HEADERS: 'Authorization, Content-Type',
      KEYLEASE_CORS_MAX_AGE_SECONDS: '30',
    });
    expect(cors.allowedOrigins).toEqual([
      'https://app.example.com',
      'https://admin.example.com',
    ]);
    expect(cors.allowedHeaders).toEqual(['authorization', 'content-type']);
    expect(cors.maxAgeSeconds).toBe(30);
  });

  it('lets credentials use explicit origins only', () => {
    const { cors } = resolveConfig({
      ...base,
      KEYLEASE_CORS_ALLOWED_ORIGINS: 'https://app.example.com',
      KEYLEASE_CORS_ALLOW_CREDENTIALS: 'true',
    });
    expect(cors.allowCredentials).toBe(true);
    expect(cors.allowedOrigins).toEqual(['https://app.example.com']);
  });

  it('rejects a wildcard origin combined with credentials', () => {
    expect(() =>
      resolveConfig({ ...base, KEYLEASE_CORS_ALLOW_CREDENTIALS: 'true' }),
    ).toThrow(ProxyConfigError);
    expect(() =>
      resolveConfig({
        ...base,
        KEYLEASE_CORS_ALLOW_CREDENTIALS: 'true',
        KEYLEASE_CORS_ALLOWED_ORIGINS: '*',
      }),
    ).toThrow(ProxyConfigError);
  });

  it('rejects malformed origins, headers and max-age values', () => {
    for (const origins of ['not-an-origin', '*, https://app.example.com']) {
      expect(() =>
        resolveConfig({ ...base, KEYLEASE_CORS_ALLOWED_ORIGINS: origins }),
      ).toThrow(ProxyConfigError);
    }
    for (const headers of ['bad header', '*, authorization']) {
      expect(() =>
        resolveConfig({ ...base, KEYLEASE_CORS_ALLOWED_HEADERS: headers }),
      ).toThrow(ProxyConfigError);
    }
    for (const maxAge of ['-1', 'soon', '90000']) {
      expect(() =>
        resolveConfig({ ...base, KEYLEASE_CORS_MAX_AGE_SECONDS: maxAge }),
      ).toThrow(ProxyConfigError);
    }
  });

  it('accepts a zero max-age', () => {
    expect(
      resolveConfig({ ...base, KEYLEASE_CORS_MAX_AGE_SECONDS: '0' }).cors.maxAgeSeconds,
    ).toBe(0);
  });
});

describe('resolveConfig KEYLEASE_PROBLEM_JSON', () => {
  it('defaults to false', () => {
    expect(resolveConfig({ KEYLEASE_UPSTREAM_URL: 'https://api.example.com' }).problemJson).toBe(false);
  });

  it('enables problem+json when true', () => {
    expect(
      resolveConfig({
        KEYLEASE_UPSTREAM_URL: 'https://api.example.com',
        KEYLEASE_PROBLEM_JSON: 'true',
      }).problemJson,
    ).toBe(true);
  });
});

describe('resolveConfig KEYLEASE_MAX_CONCURRENT_PER_LEASE (#208)', () => {
  it('defaults to 0 (unlimited) and parses non-negative integers', () => {
    expect(resolveConfig(base).maxConcurrentPerLease).toBe(0);
    expect(
      resolveConfig({ ...base, KEYLEASE_MAX_CONCURRENT_PER_LEASE: '0' }).maxConcurrentPerLease,
    ).toBe(0);
    expect(
      resolveConfig({ ...base, KEYLEASE_MAX_CONCURRENT_PER_LEASE: '4' }).maxConcurrentPerLease,
    ).toBe(4);
  });

  it('rejects negative, empty, non-numeric, and fractional values', () => {
    for (const bad of ['-1', '', 'many', '2.5']) {
      expect(() =>
        resolveConfig({ ...base, KEYLEASE_MAX_CONCURRENT_PER_LEASE: bad }),
      ).toThrow(ProxyConfigError);
    }
  });
});

describe('KEYLEASE_CONTRACT_ID validation (#205)', () => {
  const validContract = 'CC2YHTV3ZOFZJGQ5ACJAZRY46JDAF4ZUWOBMFZTSMQAFIW4UOXDA3KRC';
  const accountAddress = Keypair.random().publicKey();

  it('accepts a valid contract id, from either variable', () => {
    expect(() => assertValidContractId({ KEYLEASE_CONTRACT_ID: validContract })).not.toThrow();
    expect(() => assertValidContractId({ KEYLEASE_CONTRACT: validContract })).not.toThrow();
  });

  it('leaves a missing id to the Soroban client, which already reports it', () => {
    expect(() => assertValidContractId({})).not.toThrow();
    expect(() => assertValidContractId({ KEYLEASE_CONTRACT_ID: '' })).not.toThrow();
  });

  it('rejects a truncated id, naming the variable, the bad value and the expected C... form', () => {
    const truncated = validContract.slice(0, 40);
    let error: unknown;
    try {
      assertValidContractId({ KEYLEASE_CONTRACT_ID: truncated });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ProxyConfigError);
    const message = (error as Error).message;
    expect(message).toContain('KEYLEASE_CONTRACT_ID');
    expect(message).toContain(`"${truncated}"`);
    expect(message).toContain('starting with "C"');
  });

  it('rejects an id with a bad checksum', () => {
    const corrupted = `${validContract.slice(0, -1)}A`;
    expect(() => assertValidContractId({ KEYLEASE_CONTRACT_ID: corrupted })).toThrow(ProxyConfigError);
  });

  it('rejects an account address and says what it is', () => {
    let error: unknown;
    try {
      assertValidContractId({ KEYLEASE_CONTRACT_ID: accountAddress });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ProxyConfigError);
    expect((error as Error).message).toContain(`"${accountAddress}"`);
    expect((error as Error).message).toContain('account address');
  });

  it('rejects other junk, including surrounding whitespace', () => {
    for (const bad of ['not-an-id', ` ${validContract}`, `${validContract} `, 'c'.repeat(56)]) {
      expect(() => assertValidContractId({ KEYLEASE_CONTRACT_ID: bad })).toThrow(ProxyConfigError);
    }
  });

  it('names the alias when only KEYLEASE_CONTRACT is set', () => {
    expect(() => assertValidContractId({ KEYLEASE_CONTRACT: 'oops' })).toThrow(/KEYLEASE_CONTRACT "oops"/);
  });

  it('prefers KEYLEASE_CONTRACT_ID over the alias, as the Soroban client does', () => {
    expect(() =>
      assertValidContractId({ KEYLEASE_CONTRACT_ID: 'bad', KEYLEASE_CONTRACT: validContract }),
    ).toThrow(/KEYLEASE_CONTRACT_ID "bad"/);
    expect(() =>
      assertValidContractId({ KEYLEASE_CONTRACT_ID: validContract, KEYLEASE_CONTRACT: 'bad' }),
    ).not.toThrow();
  });

  it('startProxy fails with ProxyConfigError before opening a socket or calling RPC', async () => {
    await expect(
      startProxy({
        ...base,
        KEYLEASE_CONTRACT_ID: accountAddress,
        KEYLEASE_RPC_URL: 'http://127.0.0.1:9',
        PORT: '0',
      }),
    ).rejects.toThrow(ProxyConfigError);
  });
});
