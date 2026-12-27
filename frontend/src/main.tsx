import './index.css';
// Captures the browser's one-time install event before any screen renders.
import './lib/installPrompt';
import { isNative } from './lib/native';
import { followAddress, frameHost, mountPhoneFrame, needsPhoneFrame } from './lib/phoneFrame';

const start = () => void import('./start');
const host = frameHost();
if (host) followAddress(host);
if (!isNative && needsPhoneFrame()) mountPhoneFrame(start);
else start();
