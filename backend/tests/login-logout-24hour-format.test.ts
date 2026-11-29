import { describe, expect, it } from 'vitest';
import { formatDateDDMMYYYY, formatTime24, formatWorkingDuration } from '../src/lib/dates.js';

describe('Employee Tracking – Accurate Login & Logout Time (24-Hour Format)', () => {
  it('Test 1 – Normal Working Day: Login 09:00:00, Logout 19:30:00, Duration: 10 Hours 30 Minutes', () => {
    // 09:00:00 IST = 03:30:00 UTC
    const loginUtc = '2026-11-24T03:30:00Z';
    // 19:30:00 IST = 14:00:00 UTC
    const logoutUtc = '2026-11-24T14:00:00Z';

    const loginFormatted = formatTime24(loginUtc);
    const logoutFormatted = formatTime24(logoutUtc);
    const dateFormatted = formatDateDDMMYYYY(loginUtc);

    expect(loginFormatted).toBe('09:00:00');
    expect(logoutFormatted).toBe('19:30:00');
    expect(dateFormatted).toBe('24-11-2026');

    const durationSeconds = (new Date(logoutUtc).getTime() - new Date(loginUtc).getTime()) / 1000;
    const durationFormatted = formatWorkingDuration(durationSeconds, 'seconds');
    expect(durationFormatted).toBe('10 Hours 30 Minutes');
  });

  it('Test 2 – Afternoon Login: Login 13:15:00, Logout 21:45:00, Duration: 8 Hours 30 Minutes', () => {
    // 13:15:00 IST = 07:45:00 UTC
    const loginUtc = '2026-11-24T07:45:00Z';
    // 21:45:00 IST = 16:15:00 UTC
    const logoutUtc = '2026-11-24T16:15:00Z';

    const loginFormatted = formatTime24(loginUtc);
    const logoutFormatted = formatTime24(logoutUtc);

    expect(loginFormatted).toBe('13:15:00');
    expect(logoutFormatted).toBe('21:45:00');

    const durationSeconds = (new Date(logoutUtc).getTime() - new Date(loginUtc).getTime()) / 1000;
    const durationFormatted = formatWorkingDuration(durationSeconds, 'seconds');
    expect(durationFormatted).toBe('8 Hours 30 Minutes');
  });

  it('Test 3 – Active Session: Login 09:00:00, Status: Currently Logged In, Logout: Not Yet Logged Out', () => {
    // 09:00:00 IST = 03:30:00 UTC
    const loginUtc = '2026-11-24T03:30:00Z';
    const logoutUtc = null;

    const loginFormatted = formatTime24(loginUtc);
    const logoutFormatted = logoutUtc ? formatTime24(logoutUtc) : 'Not Yet Logged Out';
    const status = !logoutUtc ? 'Currently Logged In' : 'Logged Out';

    expect(loginFormatted).toBe('09:00:00');
    expect(logoutFormatted).toBe('Not Yet Logged Out');
    expect(status).toBe('Currently Logged In');
  });

  it('Test 4 – Midnight Session: Login 21:00:00, Logout 06:00:00 (next day), Duration: 9 Hours', () => {
    // 21:00:00 IST = 15:30:00 UTC on 2026-11-24
    const loginUtc = '2026-11-24T15:30:00Z';
    // 06:00:00 IST = 00:30:00 UTC on 2026-11-25
    const logoutUtc = '2026-11-25T00:30:00Z';

    const loginFormatted = formatTime24(loginUtc);
    const logoutFormatted = formatTime24(logoutUtc);
    const loginDate = formatDateDDMMYYYY(loginUtc);
    const logoutDate = formatDateDDMMYYYY(logoutUtc);

    expect(loginFormatted).toBe('21:00:00');
    expect(logoutFormatted).toBe('06:00:00');
    expect(loginDate).toBe('24-11-2026');
    expect(logoutDate).toBe('25-11-2026');

    const durationSeconds = (new Date(logoutUtc).getTime() - new Date(loginUtc).getTime()) / 1000;
    const durationFormatted = formatWorkingDuration(durationSeconds, 'seconds');
    expect(durationFormatted).toBe('9 Hours');
  });

  it('Mandatory 24-Hour format checks for Morning, Afternoon, Evening, Night, Midnight, Noon', () => {
    // Midnight: 00:00:00 IST = 18:30 UTC previous day
    expect(formatTime24('2026-11-24T18:30:00Z')).toBe('00:00:00');
    // Morning: 09:00:00 IST = 03:30 UTC
    expect(formatTime24('2026-11-25T03:30:00Z')).toBe('09:00:00');
    // Noon: 12:00:00 IST = 06:30 UTC
    expect(formatTime24('2026-11-25T06:30:00Z')).toBe('12:00:00');
    // Afternoon: 13:30:00 IST = 08:00 UTC
    expect(formatTime24('2026-11-25T08:00:00Z')).toBe('13:30:00');
    // Evening: 19:30:00 IST = 14:00 UTC
    expect(formatTime24('2026-11-25T14:00:00Z')).toBe('19:30:00');
    // Night: 22:15:00 IST = 16:45 UTC
    expect(formatTime24('2026-11-25T16:45:00Z')).toBe('22:15:00');
  });
});
