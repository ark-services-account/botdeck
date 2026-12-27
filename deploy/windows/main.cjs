const { app, BrowserWindow, Menu, shell, dialog } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

function address(value) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  ) {
    throw Error("Use HTTPS or a local address.");
  }
  return url;
}

app.whenReady().then(() => {
  const file = path.join(app.getPath("userData"), "computer.txt");
  const win = new BrowserWindow({
    title: "BotDeck",
    width: 1240,
    height: 860,
    minWidth: 420,
    minHeight: 540,
    backgroundColor: "#12262b",
    icon: path.join(__dirname, "icon.png"),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  const contents = win.webContents;
  let origin = null;
  const setup = (failed = false) => {
    origin = null;
    void win.loadFile("connect.html", { query: { failed: String(failed) } });
  };
  const connect = (value) => {
    const url = address(value);
    origin = url.origin;
    void win.loadURL(url.href).catch((error) => {
      if (origin === url.origin && error.code !== "ERR_ABORTED") setup(true);
    });
  };
  const external = (href) => {
    if (!URL.canParse(href)) return;
    const url = new URL(href);
    if (["https:", "http:"].includes(url.protocol) && url.origin !== origin)
      void shell.openExternal(url.href);
  };
  contents.setWindowOpenHandler(({ url }) => {
    external(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, href) => {
    if (!origin && contents.getURL().startsWith("file:")) {
      event.preventDefault();
      try {
        connect(href);
      } catch {
        setup(true);
      }
    } else if (!origin || new URL(href).origin !== origin) {
      event.preventDefault();
      external(href);
    }
  });
  contents.on("will-redirect", (event, href) => {
    if (!origin || new URL(href).origin !== origin) {
      event.preventDefault();
      setup(true);
    }
  });
  contents.on("did-finish-load", () => {
    if (origin && new URL(contents.getURL()).origin === origin) {
      try {
        fs.writeFileSync(file, origin);
      } catch {
        dialog.showErrorBox("BotDeck", "Could not remember this computer.");
      }
    }
  });
  contents.session.setPermissionRequestHandler((_wc, permission, answer, details) => {
    answer(
      Boolean(
        origin &&
        details.isMainFrame &&
        new URL(details.requestingUrl).origin === origin &&
        permission === "notifications",
      ),
    );
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Computer",
        submenu: [
          { label: "Connect to a computer…", accelerator: "Ctrl+L", click: () => setup() },
          { label: "Reload", role: "reload" },
          { role: "quit" },
        ],
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { role: "togglefullscreen" },
        ],
      },
    ]),
  );
  try {
    connect(fs.readFileSync(file, "utf8").trim());
  } catch {
    setup();
  }
});
app.on("window-all-closed", () => app.quit());
