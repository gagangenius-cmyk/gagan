// Stored XSS (lead names arrive through the public web-to-leads form):
// every template that builds HTML must escape them.
import { describe, expect, it } from 'vitest';
import { escapeHtml } from '@/lib/html';
import { buildReceiptHtml } from '@/lib/receiptTemplate';

const PAYLOADS = [
  '<img src=x onerror=alert(1)>',
  '"><script>alert(1)</script>',
  "' onmouseover='alert(1)",
  '<svg/onload=alert(1)>',
];

describe('escapeHtml', () => {
  it.each(PAYLOADS)('neutralises %s', (payload) => {
    const out = escapeHtml(payload);
    expect(out).not.toMatch(/[<>"']/);
  });
  it('handles null and numbers', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(42)).toBe('42');
  });
});

describe('payment receipt', () => {
  it.each(PAYLOADS)('renders %s as text', (payload) => {
    const html = buildReceiptHtml({
      clientName: payload, email: payload, phone: payload, passportNumber: payload, serviceName: payload,
      consultantName: payload, transactionId: payload, remark: payload, paymentMethod: payload,
      branchName: 'Dubai', currency: 'AED', totalAmount: 1000, paidAmount: 500, previouslyPaid: 0, remainingBalance: 500,
    });
    expect(html).not.toContain(payload);
    expect(html).not.toMatch(/<(img|svg)[\s/]/i);
    expect(html).not.toContain('<script>alert(1)</script>');
  });
});
