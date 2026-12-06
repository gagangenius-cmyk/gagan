// Splits a .sql file into single statements the way the mysql client does:
// `;` ends a statement unless a `DELIMITER $$` block changed the terminator
// (used by the stored procedures in migrations/*.sql). Quoted strings and
// comments are respected so a `;` inside them never splits a statement.
//
// No imports: this module is shared by the app and scripts/tenancy.ts.

export function splitSqlStatements(script: string): string[] {
  const statements: string[] = [];
  let delimiter = ';';
  let current = '';
  let quote: string | null = null;
  let i = 0;

  const flush = () => {
    const sql = current.trim();
    if (sql) statements.push(sql);
    current = '';
  };

  while (i < script.length) {
    // DELIMITER directives only count at the start of a line, outside quotes.
    if (!quote && (i === 0 || script[i - 1] === '\n')) {
      const lineEnd = script.indexOf('\n', i);
      const line = script.slice(i, lineEnd === -1 ? script.length : lineEnd);
      const directive = line.match(/^\s*DELIMITER\s+(\S+)\s*$/i);
      if (directive) {
        flush();
        delimiter = directive[1];
        i = lineEnd === -1 ? script.length : lineEnd + 1;
        continue;
      }
    }

    const ch = script[i];

    if (quote) {
      current += ch;
      if (ch === '\\' && quote !== '`') {
        current += script[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }

    if (ch === '-' && script[i + 1] === '-' && /\s/.test(script[i + 2] ?? ' ')) {
      const end = script.indexOf('\n', i);
      i = end === -1 ? script.length : end;
      continue;
    }
    if (ch === '#') {
      const end = script.indexOf('\n', i);
      i = end === -1 ? script.length : end;
      continue;
    }
    if (ch === '/' && script[i + 1] === '*') {
      const end = script.indexOf('*/', i + 2);
      i = end === -1 ? script.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      current += ch;
      i += 1;
      continue;
    }
    if (script.startsWith(delimiter, i)) {
      flush();
      i += delimiter.length;
      continue;
    }
    current += ch;
    i += 1;
  }
  flush();
  return statements;
}
