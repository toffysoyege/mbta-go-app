// make otp-check: Park Street to Harvard through the running OTP. Exits 1
// unless an itinerary rides the Red Line.

import { nextWeekdayMorning, runCheck } from './check.js';

const otpUrl = process.env['OTP_URL'] ?? `http://127.0.0.1:${process.env['OTP_PORT'] ?? '8080'}`;
const departure = nextWeekdayMorning(new Date());

console.log(`Asking ${otpUrl} for Park Street to Harvard, leaving ${departure} ...`);
const result = await runCheck(otpUrl, departure);
for (const line of result.itineraries) console.log(`  ${line}`);
console.log(result.ok ? `OTP check passed: ${result.reason}.` : `OTP check FAILED: ${result.reason}.`);
process.exitCode = result.ok ? 0 : 1;
