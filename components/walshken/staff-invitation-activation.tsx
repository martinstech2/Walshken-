"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Brand, Icon } from "./brand";
import "./staff-sign-in.css";

type Claim = { email: string; code: string };

function invitationClaim(fragment: string): Claim | null {
  const encoded = new URLSearchParams(fragment.slice(1)).get("claim");
  if (!encoded || !/^[A-Za-z0-9_-]{1,800}$/.test(encoded)) return null;
  try {
    const decoded = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
    const { email, code } = JSON.parse(new TextDecoder().decode(Uint8Array.from(decoded, byte => byte.charCodeAt(0))));
    if (typeof email === "string" && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      && typeof code === "string" && /^[A-Za-z0-9_-]{24,180}$/.test(code)) return { email, code };
  } catch { return null; }
  return null;
}

export function StaffInvitationActivation({ ready }: { ready: boolean }) {
  const loaded = useRef(false);
  const [claim, setClaim] = useState<Claim | null>(null);
  const [inspected, setInspected] = useState(false);
  const [pending, setPending] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    const fragment = window.location.hash;
    if (fragment) window.history.replaceState(null, "", window.location.pathname);
    setClaim(invitationClaim(fragment));
    setInspected(true);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!claim || pending || !ready) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = data.get("password");
    if (password !== data.get("confirmPassword")) {
      setError("The passwords do not match.");
      form.querySelector<HTMLInputElement>('input[name="confirmPassword"]')?.focus();
      return;
    }
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/workspace/session/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: claim.email, code: claim.code, password, onboardingActivation: true }),
      });
      const result = await response.json();
      if (!response.ok || !result.signInRequired) {
        throw new Error(result.error || "Unable to activate access. Ask your administrator to check your invitation.");
      }
      form.reset();
      setClaim(null);
      setComplete(true);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Unable to activate access. Try again.");
    } finally {
      setPending(false);
    }
  }

  return <main className="auth-page staff-sign-in">
    <div className="auth-side"><Brand/><div className="auth-story">
      <p className="auth-story-title">Walshken staff portal</p><p>Access your team, assignments and schedule in one secure workspace.</p>
    </div><a href="/" className="text-link"><Icon name="left" size={16}/> Corporate website</a></div>
    <div className="auth-main"><div className="auth-shell">
      <span className="icon-tile"><Icon name="lock" size={23}/></span>
      <h1>{complete ? "Staff access activated" : "Activate staff access"}</h1>
      {complete ? <><p role="status">Your password is saved. Sign in to finish setting up your access.</p><a className="btn btn-blue" href="/staff">Staff sign in <Icon name="right" size={16}/></a></>
        : !ready ? <p>Staff activation requires a connected workspace database.</p>
        : !inspected ? <p role="status">Checking the invitation link…</p>
        : !claim ? <><p>Open the invitation link from the email, or use your activation code on the staff sign-in page.</p><a className="btn btn-outline" href="/staff">Staff sign in</a></>
        : <>
          <p>Set your password for <strong>{claim.email}</strong>. This invitation can be used once.</p>
          <form className="auth-form" method="post" onSubmit={submit} aria-busy={pending || undefined}>
            <input name="username" type="hidden" autoComplete="username" value={claim.email}/>
            <div className="auth-password"><label htmlFor="staff-activation-password">New password
              <input id="staff-activation-password" name="password" type={showPassword ? "text" : "password"} required
                minLength={6} maxLength={160} autoComplete="new-password" aria-describedby="staff-activation-password-help"/>
            </label>
              <button type="button" className="auth-reveal" aria-controls="staff-activation-password"
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword(visible => !visible)}>{showPassword ? "Hide" : "Show"}</button>
            </div>
            <p className="form-note" id="staff-activation-password-help">The server checks the password policy for this account. Original roster accounts use exactly 6 alphanumeric characters.</p>
            <label>Confirm new password<input name="confirmPassword" type="password" required minLength={6} maxLength={160} autoComplete="new-password"/></label>
            {error && <p className="form-error" role="alert"><Icon name="alert" size={16}/>{error}</p>}
            <button className="btn btn-blue" disabled={pending}>{pending ? "Activating…" : "Activate staff access"} <Icon name="right" size={16}/></button>
          </form>
        </>}
    </div></div>
  </main>;
}
