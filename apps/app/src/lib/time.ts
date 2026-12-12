/** The cafe runs on Melbourne time, whatever region the server is in. */
export const TIMEZONE = 'Australia/Melbourne';

const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('en-AU', { timeZone: TIMEZONE, hour: 'numeric', minute: '2-digit', hour12: true });
const dayFmt = new Intl.DateTimeFormat('en-AU', { timeZone: TIMEZONE, weekday: 'short', day: 'numeric', month: 'short' });

/** YYYY-MM-DD in Melbourne. Orders are numbered per service date. */
export const serviceDate = (d = new Date()) => dateFmt.format(d);
/** "10:42 am" */
export const clock = (d: Date) => timeFmt.format(d).replace(/\s/g, ' ').toLowerCase();
/** "Fri 12 Dec" */
export const shortDay = (d: Date) => dayFmt.format(d);
/** "Fri 12 Dec, 10:42 am", or just the time for today. */
export const when = (d: Date) => (serviceDate(d) === serviceDate() ? clock(d) : `${shortDay(d)}, ${clock(d)}`);

/** The UTC instant at which a Melbourne calendar day starts, for range queries. */
export function startOfServiceDate(date: string): Date {
	const [y, m, d] = date.split('-').map(Number);
	// Melbourne is UTC+10 or +11. Guess +10, then correct by however far the guess is out.
	const guess = new Date(Date.UTC(y, m - 1, d, -10));
	const hour = Number(new Intl.DateTimeFormat('en-AU', { timeZone: TIMEZONE, hour: 'numeric', hourCycle: 'h23' }).format(guess));
	return new Date(guess.getTime() - (hour === 0 ? 0 : hour > 12 ? hour - 24 : hour) * 3_600_000);
}

export const addDays = (date: string, n: number) => {
	const [y, m, d] = date.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
