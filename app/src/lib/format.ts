/** Token units as people read them: 96400000 -> "96.40". */
export function fmtAmount(units: bigint | number, decimals = 6) {
  const value = Number(units) / 10 ** decimals;
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtWhen(unixSeconds: bigint | number) {
  return new Date(Number(unixSeconds) * 1000).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** "29d 4h left" / "expired 2h ago". */
export function fmtLeft(unixSeconds: bigint | number) {
  const seconds = Number(unixSeconds) - Math.floor(Date.now() / 1000);
  const abs = Math.abs(seconds);
  const span = abs >= 86_400 ? `${Math.floor(abs / 86_400)}d ${Math.floor((abs % 86_400) / 3_600)}h` : `${Math.max(1, Math.floor(abs / 3_600))}h`;
  return seconds >= 0 ? `${span} left` : `expired ${span} ago`;
}
