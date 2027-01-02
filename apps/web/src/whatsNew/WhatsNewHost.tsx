import { T, useGT, useLocale } from "gt-react";
import { MegaphoneIcon, XIcon } from "lucide-react";
import { useEffect, useId } from "react";

import { BRAND } from "@t3tools/shared/branding";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Switch } from "../components/ui/switch";
import { usePrimaryEnvironment } from "../state/environments";
import { RELEASES, type Release } from "./releases";
import {
  checkForUpdate,
  CURRENT_VERSION,
  hideUpdate,
  reloadIfUnused,
  releasesAfter,
  setWhatsNewOpen,
  useAvailableUpdate,
  useHiddenBuild,
  useWhatsNewOpen,
  useWhatsNewPreference,
} from "./state";

const CHECK_EVERY_MS = 5 * 60_000;
const RELOAD_HIDDEN_AFTER_MS = 60_000;

/** Mounted once for the signed-in app: looks for a newer build, and says what changed. */
export function WhatsNewHost() {
  // An update restarts the server, so the moment the connection returns is the moment to look.
  const connected = usePrimaryEnvironment()?.connection.phase === "connected";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Asks the server for its build on a timer, on return to the page and on reconnect.
  useEffect(() => {
    if (!connected) return;
    let hiddenSince = document.hidden ? Date.now() : null;
    const check = async () => {
      if (!document.hidden) hiddenSince = null;
      else hiddenSince ??= Date.now();
      await checkForUpdate();
      // Nobody sees it happen, and the page is up to date when they come back.
      if (hiddenSince !== null && Date.now() - hiddenSince > RELOAD_HIDDEN_AFTER_MS) {
        reloadIfUnused();
      }
    };
    void check();
    const timer = setInterval(() => void check(), CHECK_EVERY_MS);
    const onVisibility = () => void check();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [connected]);
  return (
    <>
      <UpdateBanner />
      <WhatsNewDialog />
    </>
  );
}

function UpdateBanner() {
  const gt = useGT();
  const update = useAvailableUpdate();
  const hidden = useHiddenBuild();
  const dialogOpen = useWhatsNewOpen();
  const visible = update !== null && update.build !== hidden && !dialogOpen;
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+var(--workspace-topbar-height)+--spacing(2))] z-40 flex justify-center px-3"
    >
      {visible ? (
        <div className="dropdown-glass pointer-events-auto flex max-w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-xl py-2 ps-4 pe-2 text-sm text-popover-foreground shadow-lg">
          <span className="flex items-center gap-2 font-medium">
            <MegaphoneIcon aria-hidden className="size-4 shrink-0" />
            <T>New updates are available</T>
          </span>
          <div className="ms-auto flex items-center gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setWhatsNewOpen(true)}>
              <T>What's new</T>
            </Button>
            <Button size="sm" onClick={() => window.location.reload()}>
              <T>Update now</T>
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Update later`}
              onClick={() => hideUpdate(update.build)}
            >
              <XIcon />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function WhatsNewDialog() {
  const gt = useGT();
  const switchId = useId();
  const update = useAvailableUpdate();
  const requested = useWhatsNewOpen();
  const [{ show, seen }, setPreference] = useWhatsNewPreference();
  const unseen = seen === null ? [RELEASES[0]] : releasesAfter(seen, RELEASES);
  const announcing = !requested && show !== false && unseen.length > 0;
  const asking = announcing && show === null;

  const newest = update?.releases[0]?.version ?? CURRENT_VERSION;
  const close = (answer: boolean | null = show) => {
    setPreference({ show: answer, seen: requested ? newest : CURRENT_VERSION });
    setWhatsNewOpen(false);
  };

  const app = BRAND.name;
  return (
    <Dialog open={requested || announcing} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`What's new in ${{ app }}`}</DialogTitle>
          <DialogDescription>
            {requested && update !== null
              ? gt`You are on version ${{ version: CURRENT_VERSION }}. Updating refreshes this page.`
              : gt`You are on version ${{ version: CURRENT_VERSION }}.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {!requested ? (
            <ReleaseNotes releases={unseen} />
          ) : update === null ? (
            <ReleaseNotes releases={RELEASES} />
          ) : update.releases.length > 0 ? (
            <ReleaseNotes releases={update.releases} />
          ) : (
            <p className="text-sm">
              <T>Small fixes and improvements.</T>
            </p>
          )}
        </DialogPanel>
        <DialogFooter className="sm:items-center">
          {asking ? (
            <>
              <p className="text-sm sm:me-auto">
                <T>Show this after each update?</T>
              </p>
              <Button variant="outline" onClick={() => close(false)}>
                <T>No thanks</T>
              </Button>
              <DialogAction onClick={() => close(true)}>
                <T>Yes, show me</T>
              </DialogAction>
            </>
          ) : (
            <>
              <label htmlFor={switchId} className="flex items-center gap-2 text-sm sm:me-auto">
                <Switch
                  id={switchId}
                  checked={show === true}
                  onCheckedChange={(checked) =>
                    setPreference((current) => ({ ...current, show: checked }))
                  }
                />
                <T>Show this after each update</T>
              </label>
              {requested && update !== null ? (
                <DialogAction
                  onClick={() => {
                    close();
                    window.location.reload();
                  }}
                >
                  <T>Update now</T>
                </DialogAction>
              ) : (
                <DialogAction onClick={() => close()}>
                  <T context="button, closes the dialog">Done</T>
                </DialogAction>
              )}
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ReleaseNotes({ releases }: { releases: ReadonlyArray<Release> }) {
  const locale = useLocale();
  const day = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  });
  return releases.map(({ version, date, changes }) => (
    <section key={version} className="flex flex-col gap-2 text-sm">
      <h3 className="flex items-baseline gap-2 font-medium">
        <span className="tabular-nums">{version}</span>
        <time dateTime={date} className="font-normal text-muted-foreground text-xs">
          {day.format(new Date(date))}
        </time>
      </h3>
      <ul className="flex list-disc flex-col gap-1.5 ps-5">
        {changes.map((change) => (
          <li key={change}>{change}</li>
        ))}
      </ul>
    </section>
  ));
}
