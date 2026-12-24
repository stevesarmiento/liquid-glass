/**
 * Which browsers the real-browser suites run in. Default: the system Chrome
 * (no download). `LG_BROWSER=webkit|firefox|all` adds Playwright's own
 * builds (`bunx playwright install webkit firefox` once).
 */
type Instance = { browser: "chromium" | "webkit" | "firefox"; launch?: { channel: string } };

const ALL: Record<string, Instance> = {
  chromium: { browser: "chromium", launch: { channel: "chrome" } },
  webkit: { browser: "webkit" },
  firefox: { browser: "firefox" },
};

export function browserInstances(): Instance[] {
  const wanted = (process.env.LG_BROWSER ?? "chromium").toLowerCase();
  if (wanted === "all") return Object.values(ALL);
  const picked = wanted
    .split(",")
    .map((name) => ALL[name.trim()])
    .filter(Boolean);
  return picked.length > 0 ? picked : [ALL.chromium];
}
