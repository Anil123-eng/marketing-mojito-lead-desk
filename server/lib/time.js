const IST_OFFSET = '+05:30';

function datePartsInIST(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function addCalendarDays(ymd, amount) {
  const date = new Date(`${ymd}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function istDayWindow(ymd) {
  return {
    start: new Date(`${ymd}T00:00:00.000${IST_OFFSET}`),
    end: new Date(`${addCalendarDays(ymd, 1)}T00:00:00.000${IST_OFFSET}`),
  };
}

export function currentIstDayWindow(now = new Date()) {
  const ymd = datePartsInIST(now);
  return { ymd, ...istDayWindow(ymd) };
}

export function previousIstDayWindow(now = new Date()) {
  const ymd = addCalendarDays(datePartsInIST(now), -1);
  return { ymd, ...istDayWindow(ymd) };
}
