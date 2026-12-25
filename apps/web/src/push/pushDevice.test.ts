import { expect, it } from "vite-plus/test";

import { pushObstacle, type PushEnvironment } from "./pushDevice";

const able: PushEnvironment = {
  desktopApp: false,
  secure: true,
  ios: false,
  standalone: false,
  hasPush: true,
  permission: "default",
};

it("offers push only where it can work, and says why not elsewhere", () => {
  expect(pushObstacle(able)).toBeNull();
  expect(pushObstacle({ ...able, permission: "granted" })).toBeNull();
  expect(pushObstacle({ ...able, desktopApp: true })).toBe("desktop-app");
  expect(pushObstacle({ ...able, secure: false })).toBe("insecure");
  expect(pushObstacle({ ...able, hasPush: false })).toBe("unsupported");
  expect(pushObstacle({ ...able, permission: "denied" })).toBe("blocked");
});

it("asks an iPhone for the Home Screen before anything else", () => {
  const safari = { ...able, ios: true, hasPush: false, permission: null };
  expect(pushObstacle(safari)).toBe("home-screen");
  expect(pushObstacle({ ...safari, standalone: true })).toBe("unsupported");
  expect(pushObstacle({ ...able, ios: true, standalone: true })).toBeNull();
});
