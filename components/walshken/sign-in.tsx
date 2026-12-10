"use client";
import { useState, type FormEvent } from "react";
import { Brand, Icon } from "./brand";
import "./staff-sign-in.css";

export function SignIn({ready,initial,usernameEnabled=false,unavailableMessage="Staff access opens when the Walshken database is connected."}:{ready:boolean;initial:boolean;usernameEnabled?:boolean;unavailableMessage?:string}){
  const [mode,setMode]=useState(initial?"bootstrap":"login");
  const [identifier,setIdentifier]=useState("");
  const [authenticator,setAuthenticator]=useState(false);
  const [notice,setNotice]=useState("");
  const [error,setError]=useState(""),[pending,setPending]=useState(false);
  const [showPassword,setShowPassword]=useState(false);
  const [shortPasswordPolicy,setShortPasswordPolicy]=useState(false);
  const recovering=mode==="recover";
  const activate=mode==="activate";
  const bootstrap=mode==="bootstrap";
  const firstPassword=mode==="first-password";
  const usernameField=usernameEnabled&&!bootstrap;
  function choose(next: string) {
    setMode(next);
    setError("");
    setNotice("");
    setShowPassword(false);
    setAuthenticator(false);
    setShortPasswordPolicy(false);
  }
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending)return;setPending(true);setError("");
    const form=event.currentTarget;
    const data=Object.fromEntries(new FormData(form));
    setIdentifier(String(data.identifier??data.email??""));
    try{
      const response=await fetch(`/api/workspace/session/${mode}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
      const result=await response.json().catch(()=>({error:"The server did not return a usable response."}));
      if (mode==="login" && response.status===428 && result.passwordChangeRequired) {
        choose("first-password");
        setShortPasswordPolicy(result.passwordPolicy==="six-alphanumeric");
        setPending(false);
        return;
      }
      if (mode==="login" && response.status===428 && result.authenticatorRequired) {
        setAuthenticator(true);
        form.querySelector<HTMLInputElement>('input[name="password"]')?.focus();
        setPending(false);
        return;
      }
      if (!response.ok) throw new Error(result.error??"This action could not be completed.");
      if (result.signInRequired) {
        choose("login");
        setNotice("Password saved. Sign in to continue.");
        setPending(false);
        return;
      }
      window.location.assign(window.location.pathname + window.location.search);
    }catch(e){setError(e instanceof Error?e.message:"Try again.");setPending(false);}
  }
  return <main className="auth-page staff-sign-in">
    <div className="auth-side"><Brand/><div className="auth-story">
      <p className="auth-story-title">Walshken staff portal</p><p>Access your team, assignments and schedule in one secure workspace.</p>
    </div><a href="/" className="text-link"><Icon name="left" size={16}/> Corporate website</a></div>
    <div className="auth-main"><div className="auth-shell">
      <span className="icon-tile"><Icon name="lock" size={23}/></span>
      <h1>{bootstrap?"Set up Walshken":recovering?"Reset your password":activate?"Activate access or reset password":firstPassword?"Create your password":"Staff sign in"}</h1>
      <p>{!ready?unavailableMessage:bootstrap?"Create the first administrator using the configured work email and setup code.":recovering
        ?"Use one saved recovery code to choose a new password. You’ll still need an authenticator code or a different recovery code to sign in."
        :activate?"Use the one-time code from your administrator to set your password."
        :firstPassword?"Replace the temporary password your administrator gave you before opening the staff portal."
        :usernameEnabled?"Use your work email or the sign-in name your administrator gave you.":"Sign in with your Walshken work email."}</p>
      {ready&&<form className="auth-form" method="post" onSubmit={submit} key={mode} aria-busy={pending||undefined}>
        {mode==="bootstrap"&&<label>Full name<input name="name" required autoComplete="name" maxLength={100}/></label>}
        <label>{usernameField?"Work email or username":"Work email"}<input name={usernameField?"identifier":"email"} type={usernameField?"text":"email"} defaultValue={identifier} required autoComplete="username" maxLength={254} autoCapitalize="none" spellCheck={false}/></label>
        {mode!=="login"&&!firstPassword&&<label>{bootstrap?"Setup code":recovering?"Saved recovery code":"Activation or reset code"}<input name="code" type="password" required maxLength={180} autoComplete="off"/></label>}
        <div className="auth-password"><label htmlFor="staff-password">{firstPassword?"Temporary password":"Password"}<input id="staff-password" name="password" type={showPassword?"text":"password"} required minLength={mode==="login"||firstPassword?undefined:6} maxLength={160}
          autoComplete={mode==="login"||firstPassword?"current-password":"new-password"} placeholder={mode==="login"||firstPassword?undefined:"Set your password"}/></label>
          <button type="button" className="auth-reveal" aria-controls="staff-password" aria-label={showPassword?"Hide password":"Show password"} onClick={()=>setShowPassword(visible=>!visible)}>{showPassword?"Hide":"Show"}</button></div>
        {firstPassword&&<>
          <label>New password<input name="newPassword" type="password" autoComplete="new-password" required minLength={shortPasswordPolicy?6:12} maxLength={shortPasswordPolicy?6:160} pattern={shortPasswordPolicy?"[A-Za-z0-9]{6}":undefined}/></label>
          <label>Confirm new password<input name="confirmPassword" type="password" autoComplete="new-password" required minLength={shortPasswordPolicy?6:12} maxLength={shortPasswordPolicy?6:160} pattern={shortPasswordPolicy?"[A-Za-z0-9]{6}":undefined}/></label>
        </>}
        {mode==="login"&&(!usernameEnabled||authenticator)&&<label>Authenticator or recovery code {!usernameEnabled&&<small>(if set up)</small>}<input name="mfaCode" required={authenticator} aria-describedby={authenticator?"staff-authenticator-help":undefined} autoComplete="one-time-code" maxLength={24} autoCapitalize="none" spellCheck={false}/></label>}
        {authenticator&&<p className="form-note" id="staff-authenticator-help" role="status">Enter a current authenticator code or one of your unused recovery codes.</p>}
        {notice&&<p className="form-success" role="status"><Icon name="success" size={16}/>{notice}</p>}
        {error&&<p className="form-error" role="alert"><Icon name="alert" size={16}/>{error}</p>}
        <button className="btn btn-blue" disabled={pending}>{pending?"Working…":bootstrap?"Create administrator":mode!=="login"?"Save password":"Sign in"}<Icon name="right" size={16}/></button>
      </form>}
      {ready&&!initial&&<div className="auth-options">
        {mode==="login"?<>
          <button type="button" className="text-link auth-toggle" onClick={()=>choose("activate")}>I have an activation or admin reset code</button>
          <button type="button" className="text-link auth-toggle" onClick={()=>choose("recover")}>Reset password with a recovery code</button>
        </>:<button type="button" className="text-link auth-toggle" onClick={()=>choose("login")}>Back to sign in</button>}
      </div>}
    </div></div>
  </main>;
}
