import nodemailer from 'nodemailer';
import { describe, expect, it } from 'vitest';
import { formatAddress, normalizeAddress, parseAddress } from '../src/lib/mailAddress.js';

const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
const send = (from: string | { name: string; address: string }, to: string) =>
  transport.sendMail({ from, to, subject: 's', text: 't' });

describe('email addresses', () => {
  const names = ['BSC Textiles Workforce', 'BSC @ Work', 'BSC Textiles, Pvt. Ltd.', 'Sales (HR)', 'Ravi "RK" K', 'Ravi \\',
    "O'Neil & Sons", 'ರವಿ ಕುಮಾರ್', 'Boss <x@y.in>', 'a: b; c', 'Two\r\nBcc: x@y.in', '', null];

  it.each(names)('mail is accepted from and to %j, and only at the right address', async name => {
    const info = await send(formatAddress(name, 'office@bsc.in'), formatAddress(name, 'person@bsc.in'));
    expect(info.envelope).toEqual({ from: 'office@bsc.in', to: ['person@bsc.in'] });
  });

  it('accepts the sender form used by the settings test email', async () => {
    const info = await send({ name: 'BSC @ Work', address: 'office@bsc.in' }, 'person@bsc.in');
    expect(info.envelope.from).toBe('office@bsc.in');
  });

  it('keeps a plain sender as it was and repairs one saved without quotes', () => {
    expect(normalizeAddress('BSC Textiles Workforce <a@bsc.in>')).toBe('BSC Textiles Workforce <a@bsc.in>');
    expect(normalizeAddress('BSC @ Work <a@bsc.in>')).toBe('"BSC @ Work" <a@bsc.in>');
    expect(normalizeAddress('"BSC @ Work" <a@bsc.in>')).toBe('"BSC @ Work" <a@bsc.in>');
    expect(normalizeAddress('a@bsc.in')).toBe('a@bsc.in');
  });

  it('shows the name without quotes on the settings page', () => {
    expect(parseAddress(formatAddress('BSC @ Work', 'a@bsc.in'))).toEqual({ name: 'BSC @ Work', email: 'a@bsc.in' });
  });
});
