import type { AnyRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { isElectron } from "../env";

/** What push can do on this device right now. */
export type PushStatus =
  | "checking"
  | "desktop-app"
  | "insecure"
  | "home-screen"
  | "unsupported"
  | "blocked"
  | "off"
  | "on";

const PushProblem = Schema.Literals([
  "permission-dismissed",
  "browser-refused",
  "server-refused",
  "signed-out",
  "test-failed",
  "test-gone",
]);
export type PushProblem = typeof PushProblem.Type;

class PushError extends Schema.TaggedError<PushError>()("PushError", { problem: PushProblem }) {}

export interface PushState {
  readonly status: PushStatus;
  readonly busy: boolean;
  readonly problem: PushProblem | null;
  readonly testSent: boolean;
}

const WORKER_URL = "/sw.js";
/** The first sign-up on a new Chrome profile took 3 to 35 seconds in tests, and offline it never ends. */
const SUBSCRIBE_TIMEOUT_MS = 90_000;

let state: PushState = { status: "checking", busy: false, problem: null, testSent: false };
const listeners = new Set<() => void>();

function update(change: Partial<PushState>) {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

export const getPushState = () => state;

export function subscribePushState(listener: () => void): () => void {
  listeners.add(listener);
  // Permission can change in the browser's own settings while the page stays open.
  if (!state.busy) void refresh();
  return () => {
    listeners.delete(listener);
  };
}

export interface PushEnvironment {
  readonly desktopApp: boolean;
  readonly secure: boolean;
  readonly ios: boolean;
  readonly standalone: boolean;
  readonly hasPush: boolean;
  readonly permission: NotificationPermission | null;
}

/** Why this device cannot have push, or null when it can. */
export function pushObstacle(environment: PushEnvironment): PushStatus | null {
  if (environment.desktopApp) return "desktop-app";
  if (!environment.secure) return "insecure";
  // iOS gives web push only to an app opened from the Home Screen, and hides the API elsewhere.
  if (environment.ios && !environment.standalone) return "home-screen";
  if (!environment.hasPush || environment.permission === null) return "unsupported";
  return environment.permission === "denied" ? "blocked" : null;
}

function readEnvironment(): PushEnvironment {
  const { userAgent, platform, maxTouchPoints } = navigator;
  return {
    desktopApp: isElectron,
    secure: window.isSecureContext,
    // An iPad calls itself a Mac, but no Mac has a touch screen.
    ios: /iPhone|iPad|iPod/.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1),
    standalone:
      window.matchMedia("(display-mode: standalone)").matches ||
      ("standalone" in navigator && navigator.standalone === true),
    hasPush: "serviceWorker" in navigator && "PushManager" in window,
    permission: typeof Notification === "undefined" ? null : Notification.permission,
  };
}

const currentObstacle = () => pushObstacle(readEnvironment());

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

async function post(path: string, body: unknown): Promise<Response> {
  const response = await fetch(`/api/push/${path}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new PushError({ problem: response.status === 401 ? "signed-out" : "server-refused" });
  return response;
}

const isPushError = Schema.is(PushError);
const problemOf = (error: unknown, otherwise: PushProblem): PushProblem =>
  isPushError(error) ? error.problem : otherwise;

const toBase64Url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** Subscribes this browser with the server's current key and tells the server about it. */
async function register(): Promise<void> {
  const answer: unknown = await (await post("key", {})).json();
  const key =
    typeof answer === "object" && answer !== null && "publicKey" in answer
      ? String(answer.publicKey)
      : "";
  await navigator.serviceWorker.register(WORKER_URL, { scope: "/", updateViaCache: "none" });
  const { pushManager } = await navigator.serviceWorker.ready;
  let subscription = await pushManager.getSubscription();
  const subscribedKey = subscription?.options.applicationServerKey;
  // The server made new keys, so this subscription can never be used again.
  if (subscription && subscribedKey && toBase64Url(subscribedKey) !== key) {
    await subscription.unsubscribe();
    subscription = null;
  }
  if (!subscription) {
    const subscribing = pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    subscription = await Promise.race([
      subscribing,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), SUBSCRIBE_TIMEOUT_MS)),
    ]).catch(() => null);
    if (!subscription) throw new PushError({ problem: "browser-refused" });
  }
  await post("subscribe", subscription);
}

async function refresh(): Promise<void> {
  const obstacle = currentObstacle();
  if (obstacle !== null) return update({ status: obstacle });
  const subscription = await currentSubscription().catch(() => null);
  if (state.busy) return;
  update({ status: subscription && Notification.permission === "granted" ? "on" : "off" });
}

async function run(change: () => Promise<Partial<PushState>>, otherwise: PushProblem) {
  if (state.busy) return;
  update({ busy: true, problem: null, testSent: false });
  try {
    update({ ...(await change()), busy: false });
  } catch (error) {
    update({ busy: false, problem: problemOf(error, otherwise) });
  }
}

/** Must be called from a click: browsers only ask for permission then. */
export function enablePush(): Promise<void> {
  return run(async () => {
    const permission = await Notification.requestPermission();
    if (permission === "denied") return { status: "blocked" };
    if (permission !== "granted") return { status: "off", problem: "permission-dismissed" };
    await register();
    return { status: "on" };
  }, "browser-refused");
}

export function disablePush(): Promise<void> {
  return run(async () => {
    const subscription = await currentSubscription();
    if (subscription) {
      // The browser first: once it lets go, a server that never hears of it cannot reach us.
      await subscription.unsubscribe();
      await post("unsubscribe", { endpoint: subscription.endpoint }).catch(() => undefined);
    }
    return { status: "off" };
  }, "browser-refused");
}

export function testPush(): Promise<void> {
  return run(async () => {
    const subscription = await currentSubscription();
    if (!subscription) return { status: "off" };
    const answer: unknown = await (await post("test", { endpoint: subscription.endpoint })).json();
    const delivery =
      typeof answer === "object" && answer !== null && "delivery" in answer
        ? answer.delivery
        : "failed";
    if (delivery === "sent") return { testSent: true };
    return { problem: delivery === "failed" ? "test-failed" : "test-gone" };
  }, "test-failed");
}

/**
 * Tells the server again about a device that has push on, because its address or its session may
 * have changed since, and opens the thread of a clicked notification without reloading the page.
 */
export function startPushDevice(router: AnyRouter): void {
  if (!("serviceWorker" in navigator) || isElectron) return;
  navigator.serviceWorker.addEventListener("message", (event: MessageEvent<unknown>) => {
    const { data } = event;
    if (typeof data !== "object" || data === null || !("type" in data) || !("path" in data)) return;
    if (data.type !== "open-thread" || typeof data.path !== "string") return;
    event.ports[0]?.postMessage(true);
    void router.navigate({ href: data.path });
  });
  if (currentObstacle() !== null || Notification.permission !== "granted") return;
  void currentSubscription()
    .then((subscription) => (subscription ? register() : undefined))
    // Signed out or offline: the next visit tries again.
    .catch(() => undefined);
}
