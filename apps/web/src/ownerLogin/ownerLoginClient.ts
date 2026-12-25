const LOGIN_PATH = "/api/auth/owner-login";
const STATUS_TIMEOUT_MS = 4_000;

/**
 * Whether this server offers the owner login. Off, too old, unreachable and slow all read as no,
 * which leaves the pairing page exactly as it was.
 */
export async function isOwnerLoginOffered(): Promise<boolean> {
  try {
    const response = await fetch(`${LOGIN_PATH}/status`, {
      method: "POST",
      credentials: "same-origin",
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null && "enabled" in body && body.enabled === true;
  } catch {
    return false;
  }
}

export type OwnerLoginResult = "ok" | "refused" | "unreachable";

export async function submitOwnerLogin(input: {
  readonly password: string;
  readonly code: string;
}): Promise<OwnerLoginResult> {
  try {
    const response = await fetch(LOGIN_PATH, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (response.ok) return "ok";
    return response.status === 401 ? "refused" : "unreachable";
  } catch {
    return "unreachable";
  }
}

/** Ends this browser's session on the server and clears its cookie. */
export async function signOutOwner(): Promise<boolean> {
  try {
    const response = await fetch(`${LOGIN_PATH}/sign-out`, {
      method: "POST",
      credentials: "same-origin",
    });
    return response.ok;
  } catch {
    return false;
  }
}
