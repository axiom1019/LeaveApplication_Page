import { useState } from 'react';
import { api, errorText, setSignedOut, setToken } from '../api/client';
import { Centered, Field, Modal } from '../components/ui';
import { SYSTEM_ADMIN } from '@shared/constants';

/**
 * Sign-in. govmail users who are signed in to Google never see this (they are recognised).
 * Everyone else enters their registered email and gets a 6-digit code.
 */
export function LoginPage(props: { googleEmail: string; denied: boolean; onSignedIn: () => void }) {
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState(false);

  const send = async () => {
    setBusy(true);
    setErr('');
    try {
      await api('api_requestCode', { email });
      setStep('code');
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const verify = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await api('api_verifyCode', { email, code });
      setSignedOut(false);
      setToken(r.token);
      props.onSignedIn();
    } catch (e) {
      setErr(errorText(e));
      setHelp(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Centered>
      <div className="kicker">DHSUD Region 10</div>
      <h1>Sign in</h1>
      <p className="lead">DHSUD Region 10 staff records. File your leave (CSC Form No. 6) online, print it ready to sign, and follow its status.</p>

      {!props.denied && props.googleEmail && (
        <div className="notice info">
          You signed out. Continue as <b>{props.googleEmail}</b>, or sign in below with another registered email.
          <div style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setSignedOut(false);
                props.onSignedIn();
              }}
            >
              Continue as {props.googleEmail}
            </button>
          </div>
        </div>
      )}
      {props.denied && (
        <div className="notice">
          <b>{props.googleEmail}</b> is not registered for this system. Contact the system administrator, <b>{SYSTEM_ADMIN}</b>, to be registered, or sign in below with the email address that was registered for you.
        </div>
      )}
      {err && (
        <div className="form-err" role="alert">
          {err}
        </div>
      )}

      {step === 'email' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Field
            label="Your registered email"
            hint={`Use your dhsud.gov.ph address or the personal email that was registered for you. We email you a 6-digit code. Not registered yet? Contact the system administrator, ${SYSTEM_ADMIN}.`}
          >
            <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <button className="btn primary block" disabled={busy || !email}>
            {busy ? 'Sending…' : 'Email me a sign-in code'}
          </button>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void verify();
          }}
        >
          <div className="notice info">
            If {email} is registered, a 6-digit code is on its way. It works for 10 minutes. No code? Your email may not be registered: contact the system
            administrator, <b>{SYSTEM_ADMIN}</b>.
          </div>
          <Field label="Sign-in code">
            <input
              type="text"
              className="code-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              required
              autoFocus
            />
          </Field>
          <button className="btn primary block" disabled={busy || code.length !== 6}>
            {busy ? 'Checking…' : 'Sign in'}
          </button>
          <div className="actions" style={{ marginTop: 10, justifyContent: 'space-between' }}>
            <button type="button" className="btn" onClick={() => (setStep('email'), setCode(''))}>
              Use another email
            </button>
            <button type="button" className="btn" onClick={() => void send()} disabled={busy}>
              Send a new code
            </button>
          </div>
        </form>
      )}

      <div className="login-foot">
        Only registered staff can sign in.{' '}
        <button type="button" className="link" onClick={() => setHelp(true)}>
          Can't sign in?
        </button>
      </div>

      {help && (
        <Modal
          title="Can't sign in?"
          narrow
          onClose={() => setHelp(false)}
          footer={
            <button type="button" className="btn primary" onClick={() => setHelp(false)}>
              OK
            </button>
          }
        >
          <p>Check that you typed the email address that was registered for you. The code can take a minute to arrive; look in your spam folder too.</p>
          <p style={{ marginTop: 12 }}>
            Still can't get in? Contact the system administrator, <b>{SYSTEM_ADMIN}</b>.
          </p>
        </Modal>
      )}
    </Centered>
  );
}
