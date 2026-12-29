// POS_DESIGN.md §4 "Business day": Asia/Bangkok, rolls over at 05:00 local.

const CUTOVER_HOURS = 5;
const TZ = 'Asia/Bangkok';

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function businessDay(now: Date): string {
  const shifted = new Date(now.getTime() - CUTOVER_HOURS * 3_600_000);
  return fmt.format(shifted);
}
