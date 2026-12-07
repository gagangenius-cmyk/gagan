import { describe, expect, it } from 'vitest';
import { normalizeHost } from '@/lib/tenancy/host';
import { splitSqlStatements } from '@/lib/tenancy/sqlScript';
import { subjectHint } from '@/lib/privacy/subjectRequests';

describe('normalizeHost', () => {
  it.each([
    ['Acme.Example.com:3000', 'acme.example.com'],
    ['acme.example.com.', 'acme.example.com'],
    ['a.example.com, b.example.com', 'a.example.com'],
    ['evil.com/../x', ''],
    ['', ''],
    [null, ''],
  ])('%s -> %s', (raw, host) => expect(normalizeHost(raw)).toBe(host));
});

describe('splitSqlStatements', () => {
  it('splits on ; outside quotes and comments', () => {
    const script = "INSERT INTO t VALUES ('a;b'); -- note; here\nSELECT 1;\n/* x; y */ SELECT `c;d` FROM t;";
    expect(splitSqlStatements(script)).toHaveLength(3);
  });
  it('honours DELIMITER blocks', () => {
    const script = 'DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END$$\nDELIMITER ;\nCALL p();';
    const statements = splitSqlStatements(script);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain('SELECT 2;');
  });
});

describe('privacy request register', () => {
  it('masks the subject', () => {
    expect(subjectHint({ email: ' Jane.Doe@Example.org ', phone: '+971 50 123 4567' })).toBe('j***@example.org, ***4567');
    expect(subjectHint({ email: 'not-an-email' })).toBe('unknown');
  });
});
