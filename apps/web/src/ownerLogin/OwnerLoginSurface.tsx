import type { AuthSessionState } from "@t3tools/contracts";
import { BRAND } from "@t3tools/shared/branding";
import { T, useGT } from "gt-react";
import { type SubmitEvent, useRef, useState } from "react";

import { PairingRouteSurface } from "../components/auth/PairingRouteSurface";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";
import { type OwnerLoginResult, submitOwnerLogin } from "./ownerLoginClient";

interface Props {
  readonly auth: AuthSessionState["auth"];
  readonly initialErrorMessage?: string;
  readonly onAuthenticated: () => void;
}

/** What a browser without a session sees while the owner login is on. */
export function OwnerLoginSurface(props: Props) {
  const [pairing, setPairing] = useState(false);
  return pairing ? (
    <PairingRouteSurface {...props} />
  ) : (
    <OwnerLoginForm {...props} onUsePairing={() => setPairing(true)} />
  );
}

function OwnerLoginForm({
  initialErrorMessage,
  onAuthenticated,
  onUsePairing,
}: Props & { readonly onUsePairing: () => void }) {
  const gt = useGT();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<Exclude<OwnerLoginResult, "ok"> | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const errorMessage =
    failure === "refused"
      ? gt`Sign-in failed. Check your password and code, then wait a moment and try again.`
      : failure === "unreachable"
        ? gt`The server did not answer. Check that it is running, then try again.`
        : initialErrorMessage;

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setFailure(null);
    const result = await submitOwnerLogin({ password, code });
    if (result === "ok") {
      onAuthenticated();
      return;
    }
    setSubmitting(false);
    setFailure(result);
    // A code works once and soon expires, so the next attempt needs a new one.
    setCode("");
    codeRef.current?.focus();
  };

  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt`Sign in to ${{ product: BRAND.name }}`}
        description={gt`Use your owner password and a code from your authenticator app.`}
      />

      <form className="mt-6 space-y-4" onSubmit={(event) => void submit(event)}>
        <input type="text" name="username" autoComplete="username" defaultValue="owner" hidden />
        <div className="space-y-2">
          <label className="text-sm font-medium" htmlFor="owner-password">
            <T>Password</T>
          </label>
          <Input
            id="owner-password"
            name="password"
            type="password"
            autoComplete="current-password"
            autoFocus
            nativeInput
            readOnly={submitting}
            required
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
          />
        </div>
        <div className="space-y-2">
          <label className="text-sm font-medium" htmlFor="owner-code">
            <T>Authenticator code</T>
          </label>
          <Input
            ref={codeRef}
            id="owner-code"
            name="one-time-code"
            aria-describedby="owner-code-hint"
            autoCapitalize="none"
            autoComplete="one-time-code"
            autoCorrect="off"
            nativeInput
            readOnly={submitting}
            required
            spellCheck={false}
            value={code}
            onChange={(event) => setCode(event.currentTarget.value)}
          />
          <p id="owner-code-hint" className="text-xs text-muted-foreground">
            <T>Lost your phone? Type a recovery code instead.</T>
          </p>
        </div>

        {errorMessage ? (
          <Alert variant="error">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}
        {window.isSecureContext ? null : (
          <Alert variant="warning">
            <AlertDescription>
              <T>This page is not using HTTPS. Others on the network could read your password.</T>
            </AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={submitting} size="sm" type="submit">
            {submitting ? gt`Signing in...` : gt`Sign in`}
          </Button>
          <Button
            disabled={submitting}
            onClick={onUsePairing}
            size="sm"
            type="button"
            variant="ghost"
          >
            <T>Use a pairing link instead</T>
          </Button>
        </div>
      </form>
    </StandalonePage>
  );
}
