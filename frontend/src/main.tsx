import './index.css';
// Captures the browser's one-time install event before any screen renders.
import './lib/installPrompt';
import { isNative } from './lib/native';
import { followAddress, frameHost, mountPhoneFrame, needsPhoneFrame } from './lib/phoneFrame';

const start = () => {
  void import('./start');
  // Nobody is signed in here: fetch the sign-in page alongside the app instead of after it.
  if (!localStorage.getItem('wfm_session_known') && /^\/(login)?$/.test(window.location.pathname)) void import('./pages/Login').catch(() => undefined);
};
const host = frameHost();
if (host) followAddress(host);
if (!isNative && needsPhoneFrame()) mountPhoneFrame(start);
else start();
