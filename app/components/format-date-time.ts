// Shown in the viewer's own time zone, like the purchase deadline and the refresh time.
const syncDateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function formatSyncDateTime(value: string) {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return value;
  return syncDateTimeFormatter.format(new Date(timestamp));
}
