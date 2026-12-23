/** Tiny user-agent summariser: "Chrome 131 on Windows". Good enough for reports; not for feature detection. */
export function summarizeUserAgent(ua: string | null | undefined): string {
  if (!ua) return 'Unknown';
  const os = /Windows NT/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /(iPhone|iPad|iPod)/.test(ua)
        ? 'iOS'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'Unknown OS';
  const pick = (re: RegExp) => ua.match(re)?.[1];
  let browser = 'Unknown browser';
  const edge = pick(/Edg(?:e|A|iOS)?\/(\d+)/);
  const opera = pick(/OPR\/(\d+)/);
  const firefox = pick(/(?:Firefox|FxiOS)\/(\d+)/);
  const chrome = pick(/(?:Chrome|CriOS)\/(\d+)/);
  const safari = pick(/Version\/(\d+)(?:\.\d+)* .*Safari\//);
  if (edge) browser = `Edge ${edge}`;
  else if (opera) browser = `Opera ${opera}`;
  else if (firefox) browser = `Firefox ${firefox}`;
  else if (chrome) browser = `Chrome ${chrome}`;
  else if (safari) browser = `Safari ${safari}`;
  return `${browser} on ${os}`;
}
