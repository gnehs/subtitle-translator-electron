export function parseAllowedApiHost(apiHost: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(apiHost);
  } catch {
    throw new Error("API host must be a valid URL");
  }

  if (parsed.username || parsed.password) {
    throw new Error("API host must not contain credentials");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("API host must use HTTP or HTTPS");
  }

  return parsed;
}

export function isAllowedApiHost(apiHost: string): boolean {
  try {
    parseAllowedApiHost(apiHost);
    return true;
  } catch {
    return false;
  }
}
