// Flags `${...}` interpolations inside SQL passed to `<x>.query(\`...\`)` unless
// the interpolated expression is a recognisable SQL *fragment* (built from
// constants) or a number. Values must go through `replacements` / bind params.
//
// Allowed without comment:
//   - string literals, template literals whose own parts are allowed
//   - numbers: Number(x), parseInt/parseFloat, Math.*, numeric literals
//   - `a ? 'X' : 'Y'`, `a || ''`, `a && 'X'` built from allowed parts
//   - `<array>.join(...)` / `.map(...).join(...)` (condition / placeholder lists)
//   - identifiers / properties named like fragments: *Sql, *Clause, *Where,
//     *Condition(s), *Filter, *Order(By), *Join, *Columns, *Table, *Scope, ...
// Anything else: pass it as a replacement, or - when it really is a constant /
// whitelisted fragment - put `// sql-safe: <why>` directly above the statement.

const FRAGMENT_NAME = /(sql|clauses?|cond|where|conditions?|filters?|order(by)?|sort(by|dir|direction|column|field)?|direction|joins?|columns?|cols|table(name)?|scope|fragment|placeholders?|select(ion)?|groupby|having|expr(ession)?|setlist|assignments|updates|fields|limitoffset|pagination|case)$/i;

function isAllowed(node) {
  if (!node) return true;
  switch (node.type) {
    case 'Literal': return true;
    case 'TemplateLiteral': return node.expressions.every(isAllowed);
    case 'ConditionalExpression': return isAllowed(node.consequent) && isAllowed(node.alternate);
    case 'LogicalExpression': return isAllowed(node.left) && isAllowed(node.right);
    case 'BinaryExpression': return node.operator === '+' ? isAllowed(node.left) && isAllowed(node.right) : true;
    case 'UnaryExpression': return true;
    case 'TSAsExpression': case 'TSNonNullExpression': return isAllowed(node.expression);
    case 'Identifier': return FRAGMENT_NAME.test(node.name);
    case 'MemberExpression':
      return !node.computed && node.property.type === 'Identifier' ? FRAGMENT_NAME.test(node.property.name) : false;
    case 'CallExpression': {
      const c = node.callee;
      if (c.type === 'Identifier' && ['Number', 'parseInt', 'parseFloat'].includes(c.name)) return true;
      if (c.type === 'Identifier' && FRAGMENT_NAME.test(c.name)) return true; // buildWhereClause(), getScopeSql()
      if (c.type === 'MemberExpression' && c.object.type === 'Identifier' && c.object.name === 'Math') return true;
      if (c.type === 'MemberExpression' && !c.computed && c.property.name === 'join') return true;
      if (c.type === 'MemberExpression' && !c.computed && FRAGMENT_NAME.test(c.property.name)) return true;
      return false;
    }
    default: return false;
  }
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow interpolating values into SQL strings; use replacements' },
    schema: [],
    messages: {
      unsafe: 'Possible SQL injection: interpolated value in SQL. Pass it via `replacements`, or (if it is a constant fragment) name it *Sql/*Clause or put `// sql-safe: <why>` above the statement.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const hasSafeComment = (node) => {
      for (let n = node; n; n = n.parent) {
        if (sourceCode.getCommentsBefore(n).some((c) => /sql-safe:/.test(c.value))) return true;
        if (/Statement$|Declaration$/.test(n.type) && n.parent && /Program|BlockStatement/.test(n.parent.type)) return false;
      }
      return false;
    };
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.name !== 'query') return;
        const first = node.arguments[0];
        if (!first || first.type !== 'TemplateLiteral') return;
        if (hasSafeComment(node)) return;
        for (const expr of first.expressions) {
          if (!isAllowed(expr)) context.report({ node: expr, messageId: 'unsafe' });
        }
      },
    };
  },
};
